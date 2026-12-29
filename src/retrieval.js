import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { DEFAULT_DB_PATH } from './config.js';
import { buildFtsQuery, parseNumberedLegend } from './text.js';
import { embedOne } from './embeddings.js';
import { embedClipImages, embedClipText } from './vision.js';

function blobToVector(blob) {
  const bytes = Uint8Array.from(blob);
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
}

function dot(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += a[i] * b[i];
  return sum;
}

function round(value, digits = 4) {
  return Number(value.toFixed(digits));
}

function pageLabel(item) {
  return item.printed_page !== null
    ? `стр. ${item.printed_page}`
    : `PDF-стр. ${item.pdf_page}`;
}

function ranks(items, scoreSelector) {
  const sorted = [...items].sort((a, b) => scoreSelector(b) - scoreSelector(a));
  return new Map(sorted.map((item, index) => [item.id, index + 1]));
}

export class ManualRetriever {
  constructor(dbPath = process.env.MANUAL_DB_PATH || DEFAULT_DB_PATH) {
    this.dbPath = dbPath || DEFAULT_DB_PATH;
    if (!fs.existsSync(this.dbPath)) {
      throw new Error(`Index not found: ${this.dbPath}. Run "npm run ingest" first.`);
    }
    this.dbDir = path.dirname(path.resolve(this.dbPath));
    this.db = new DatabaseSync(this.dbPath, { readOnly: true });
    this.meta = Object.fromEntries(
      this.db.prepare('SELECT key, value FROM meta').all().map((row) => [row.key, row.value]),
    );
    this.chunks = this.db.prepare(`
      SELECT id, pdf_page, printed_page, section, chunk_index, text, embedding
      FROM chunks ORDER BY id
    `).all().map((row) => ({
      ...row,
      embedding: blobToVector(row.embedding),
    }));
    this.chunksById = new Map(this.chunks.map((chunk) => [chunk.id, chunk]));

    const hasImages = this.db.prepare(
      "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'page_images'",
    ).get();
    this.images = hasImages
      ? this.db.prepare('SELECT * FROM page_images ORDER BY id').all().map((row) => ({
        ...row,
        image_path: path.resolve(this.dbDir, row.image_path),
        clip_embedding: blobToVector(row.clip_embedding),
        text_embedding: blobToVector(row.text_embedding),
      }))
      : [];
    this.imagesById = new Map(this.images.map((image) => [image.id, image]));
  }

  close() {
    this.db.close();
  }

  info() {
    return {
      title: process.env.MANUAL_DOCUMENT_TITLE || this.meta.document_title || 'Документ без названия',
      pdf_pages: Number(this.meta.page_count || 0),
      chunks: this.chunks.length,
      page_images: this.images.length,
      embedding_model: this.meta.model_name,
      vision_model: this.meta.vision_model || null,
      retrieval: 'hybrid text: multilingual-e5-small + FTS5; images: CLIP + multilingual-e5 + FTS5',
      page_numbering: 'printed_page — номер, напечатанный на странице; pdf_page — страница PDF-файла',
    };
  }

  filterChunk(item, { page_from, page_to, section } = {}) {
    const effectivePage = item.printed_page ?? item.pdf_page;
    if (page_from !== undefined && effectivePage < page_from) return false;
    if (page_to !== undefined && effectivePage > page_to) return false;
    if (section && !item.section.toLocaleLowerCase('ru-RU').includes(section.toLocaleLowerCase('ru-RU'))) {
      return false;
    }
    return true;
  }

  lexicalCandidates(ftsQuery, options) {
    if (!ftsQuery) return [];
    const rows = this.db.prepare(`
      SELECT rowid AS id, bm25(chunks_fts) AS rank
      FROM chunks_fts WHERE chunks_fts MATCH ? ORDER BY rank LIMIT 250
    `).all(ftsQuery);
    return rows.map((row) => this.chunksById.get(Number(row.id)))
      .filter((chunk) => chunk && this.filterChunk(chunk, options));
  }

  imageLexicalCandidates(ftsQuery, options) {
    if (!ftsQuery) return [];
    const rows = this.db.prepare(`
      SELECT rowid AS id, bm25(page_images_fts) AS rank
      FROM page_images_fts WHERE page_images_fts MATCH ? ORDER BY rank LIMIT 200
    `).all(ftsQuery);
    return rows.map((row) => this.imagesById.get(Number(row.id)))
      .filter((image) => image && this.filterChunk(image, options));
  }

  async search(query, {
    limit = 5,
    page_from,
    page_to,
    section,
    semantic_weight = 1.15,
    lexical_weight = 1.0,
  } = {}) {
    query = query.trim();
    if (!query) throw new Error('Query must not be empty');
    limit = Math.max(1, Math.min(Number(limit) || 5, 10));

    const options = { page_from, page_to, section };
    const filtered = this.chunks.filter((chunk) => this.filterChunk(chunk, options));
    if (!filtered.length) return { query, results: [], total_candidates: 0 };

    const queryVector = await embedOne(query, 'query');
    const semanticRanked = filtered
      .map((chunk) => ({ chunk, semantic: dot(queryVector, chunk.embedding) }))
      .sort((a, b) => b.semantic - a.semantic);
    const semanticRank = new Map(semanticRanked.map((item, index) => [item.chunk.id, index + 1]));
    const semanticScore = new Map(semanticRanked.map((item) => [item.chunk.id, item.semantic]));
    const lexicalRanked = this.lexicalCandidates(buildFtsQuery(query), options);
    const lexicalRank = new Map(lexicalRanked.map((chunk, index) => [chunk.id, index + 1]));

    const candidates = new Map();
    for (const { chunk } of semanticRanked.slice(0, 120)) candidates.set(chunk.id, chunk);
    for (const chunk of lexicalRanked.slice(0, 120)) candidates.set(chunk.id, chunk);

    const rrfK = 60;
    const ranked = [...candidates.values()].map((chunk) => {
      const sr = semanticRank.get(chunk.id);
      const lr = lexicalRank.get(chunk.id);
      const score = (sr ? semantic_weight / (rrfK + sr) : 0) + (lr ? lexical_weight / (rrfK + lr) : 0);
      return { chunk, score };
    }).sort((a, b) => b.score - a.score);

    const maxScore = ranked[0]?.score || 1;
    const results = ranked.slice(0, limit).map(({ chunk, score }) => ({
      chunk_id: chunk.id,
      citation: pageLabel(chunk),
      printed_page: chunk.printed_page,
      pdf_page: chunk.pdf_page,
      section: chunk.section,
      score: round(score / maxScore),
      semantic_score: round(semanticScore.get(chunk.id) ?? 0),
      semantic_rank: semanticRank.get(chunk.id) ?? null,
      lexical_rank: lexicalRank.get(chunk.id) ?? null,
      text: chunk.text,
    }));

    return {
      query,
      results,
      total_candidates: filtered.length,
      note: 'Ответ давай только по найденному тексту и указывай citation. Для схем и визуального расположения используй search_manual_images.',
    };
  }

  async prepareQueryImage({ image_path, image_base64 }, temporaryDir) {
    if (image_path && image_base64) throw new Error('Pass either image_path or image_base64, not both');
    if (!image_path && !image_base64) return null;

    let input;
    if (image_path) {
      if (!fs.existsSync(image_path)) throw new Error(`Image file not found: ${image_path}`);
      input = image_path;
    } else {
      const clean = image_base64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '').replace(/\s+/g, '');
      if (!clean || clean.length > 20_000_000) throw new Error('image_base64 is empty or too large');
      input = Buffer.from(clean, 'base64');
    }

    const target = path.join(temporaryDir, 'query-image.jpg');
    await sharp(input)
      .rotate()
      .resize({ width: 2200, height: 2200, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 92 })
      .toFile(target);
    return target;
  }

  async searchImages({
    query = '',
    query_en = '',
    image_path,
    image_base64,
    limit = 3,
    page_from,
    page_to,
    section,
  } = {}) {
    if (!this.images.length) {
      throw new Error('Image index is missing. Re-run "npm run ingest" with the updated code.');
    }
    query = (query || '').trim();
    query_en = (query_en || '').trim();
    if (!query && !query_en && !image_path && !image_base64) {
      throw new Error('Provide query, query_en, image_path or image_base64');
    }
    limit = Math.max(1, Math.min(Number(limit) || 3, 5));
    const options = { page_from, page_to, section };
    const filtered = this.images.filter((image) => this.filterChunk(image, options));
    if (!filtered.length) return { query, results: [], total_candidates: 0 };

    const temporaryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'manual-image-query-'));
    try {
      const queryImagePath = await this.prepareQueryImage({ image_path, image_base64 }, temporaryDir);
      const textQuery = query || query_en;
      const textVector = textQuery ? await embedOne(textQuery, 'query') : null;
      const clipTextInput = query_en || (/[a-z]/i.test(query) ? query : '');
      const clipTextVector = clipTextInput
        ? await embedClipText(clipTextInput, this.images[0].image_path)
        : null;
      const queryImageVectors = queryImagePath
        ? await embedClipImages([queryImagePath], this.images[0].image_path)
        : null;
      const queryImageVector = queryImageVectors?.[0] || null;

      const textScores = new Map(filtered.map((image) => [image.id, textVector ? dot(textVector, image.text_embedding) : 0]));
      const clipTextScores = new Map(filtered.map((image) => [image.id, clipTextVector ? dot(clipTextVector, image.clip_embedding) : 0]));
      const clipImageScores = new Map(filtered.map((image) => [image.id, queryImageVector ? dot(queryImageVector, image.clip_embedding) : 0]));
      const lexicalRanked = this.imageLexicalCandidates(buildFtsQuery(query), options);
      const lexicalScore = new Map(lexicalRanked.map((image, index) => [image.id, 1 / (index + 1)]));

      // With a user photo, text may only rerank visually plausible candidates, never import a visually unrelated winner.
      const candidatePool = queryImageVector
        ? [...filtered].sort((a, b) => clipImageScores.get(b.id) - clipImageScores.get(a.id))
          .slice(0, Math.min(filtered.length, Math.max(25, limit * 8)))
        : filtered;

      const scoreLists = [];
      if (queryImageVector) {
        scoreLists.push([6.0, ranks(candidatePool, (image) => clipImageScores.get(image.id))]);
        if (textVector) scoreLists.push([0.5, ranks(candidatePool, (image) => textScores.get(image.id))]);
        if (clipTextVector) scoreLists.push([0.2, ranks(candidatePool, (image) => clipTextScores.get(image.id))]);
        if (lexicalRanked.length) scoreLists.push([0.05, ranks(candidatePool, (image) => lexicalScore.get(image.id) || 0)]);
      } else {
        // For Russian text queries e5 + BM25 carry intent reliably; CLIP English text cosine
        // on full-page renders adds noisy rank flips (~0.01 cosine differences) and is kept light.
        if (textVector) scoreLists.push([2.4, ranks(candidatePool, (image) => textScores.get(image.id))]);
        if (clipTextVector) scoreLists.push([0.4, ranks(candidatePool, (image) => clipTextScores.get(image.id))]);
        if (lexicalRanked.length) scoreLists.push([1.5, ranks(candidatePool, (image) => lexicalScore.get(image.id) || 0)]);
      }

      const rrfK = 60;
      const ranked = candidatePool.map((image) => {
        let score = 0;
        for (const [weight, rankMap] of scoreLists) {
          const rank = rankMap.get(image.id);
          if (rank) score += weight / (rrfK + rank);
        }
        return { image, score };
      }).sort((a, b) => b.score - a.score);

      const maxScore = ranked[0]?.score || 1;
      const results = ranked.slice(0, limit).map(({ image, score }) => {
        const legend = parseNumberedLegend(image.text);
        return {
          image_id: image.id,
          citation: pageLabel(image),
          printed_page: image.printed_page,
          pdf_page: image.pdf_page,
          section: image.section,
          width: image.width,
          height: image.height,
          image_path: image.image_path,
          ...(Object.keys(legend).length ? { legend } : {}),
          score: round(score / maxScore),
          text_score: textVector ? round(textScores.get(image.id)) : null,
          clip_text_score: clipTextVector ? round(clipTextScores.get(image.id)) : null,
          clip_image_score: queryImageVector ? round(clipImageScores.get(image.id)) : null,
          text: image.text.length > 2500 ? `${image.text.slice(0, 2500)}…` : image.text,
        };
      });

      return {
        query,
        query_en: query_en || null,
        used_query_image: Boolean(queryImageVector),
        results,
        total_candidates: filtered.length,
        ranked_candidates: candidatePool.length,
        note: 'Изображения прикреплены как MCP image blocks для твоего просмотра. Не показывай пользователю results[0] вслепую при limit>1: выбери кандидата, чья легенда/текст и картинка действительно про искомый узел (например, для кнопок ключа нужна страница с «Кнопка дистанционного запуска» в legend, а не замена батарейки CR2032), и покажи пользователю ОДНУ лучшую через Markdown ![...](<абсолютный output_image_path>). ВАЖНО для Kimi Work: inline-картинки рендерятся только по абсолютному пути внутри рабочей папки чата — если output_image_path лежит вне рабочей папки текущего чата, вызови get_manual_image с output_path внутри рабочей папки чата (или изначально передай output_dir в search_manual_images). Не используй относительные пути в Markdown и не вырезай через Bash/Python. legend (если есть) отсортирован по номеру. Положение и линии проверяй визуально, шаги — по text/read_pages. Направления пиши относительно автомобиля/детали (в сторону спинки, к двери), а не сторон картинки.',
      };
    } finally {
      fs.rmSync(temporaryDir, { recursive: true, force: true });
    }
  }

  findImageByPrintedPage(printedPage) {
    const page = Number(printedPage);
    const image = this.images.find((item) => item.printed_page === page);
    if (!image) throw new Error(`No page image found for printed_page ${printedPage}`);
    return image;
  }

  async renderImage(imageId, { crop, max_width = 1800, output_path } = {}) {
    const image = this.imagesById.get(Number(imageId));
    if (!image) throw new Error(`Image ${imageId} not found`);
    if (!fs.existsSync(image.image_path)) throw new Error(`Image file missing: ${image.image_path}`);

    max_width = Math.max(256, Math.min(Number(max_width) || 1800, 2600));
    let pipeline = sharp(image.image_path).rotate();
    let appliedCrop = null;
    if (crop) {
      const { x, y, width, height } = crop;
      if ([x, y, width, height].some((value) => typeof value !== 'number' || !Number.isFinite(value))) {
        throw new Error('Crop coordinates must be finite numbers');
      }
      if (x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > 1.001 || y + height > 1.001) {
        throw new Error('Crop must satisfy 0 <= x,y, 0 < width,height and x+width, y+height <= 1');
      }
      const left = Math.max(0, Math.min(image.width - 1, Math.floor(x * image.width)));
      const top = Math.max(0, Math.min(image.height - 1, Math.floor(y * image.height)));
      const w = Math.min(image.width - left, Math.max(1, Math.round(width * image.width)));
      const h = Math.min(image.height - top, Math.max(1, Math.round(height * image.height)));
      appliedCrop = { left, top, width: w, height: h };
      pipeline = pipeline.extract(appliedCrop);
    }

    const { data, info } = await pipeline
      .resize({ width: max_width, withoutEnlargement: true })
      .jpeg({ quality: 92 })
      .toBuffer({ resolveWithObject: true });

    let targetPath;
    if (output_path) {
      if (typeof output_path !== 'string' || !output_path.trim()) throw new Error('output_path must be a non-empty path');
      targetPath = path.resolve(output_path.trim());
      if (!/\.jpe?g$/i.test(targetPath)) targetPath += '.jpg';
    } else {
      const renderedDir = path.join(this.dbDir, 'rendered');
      const hash = crypto.createHash('sha256')
        .update(JSON.stringify({ id: image.id, crop: appliedCrop, max_width }))
        .digest('hex')
        .slice(0, 12);
      const pagePart = image.printed_page ?? image.pdf_page;
      targetPath = path.join(renderedDir, `p${pagePart}-i${image.id}-${hash}.jpg`);
    }
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, data);

    const legend = parseNumberedLegend(image.text);
    return {
      data_base64: data.toString('base64'),
      mime_type: 'image/jpeg',
      output_image_path: targetPath,
      output_width: info.width,
      output_height: info.height,
      applied_crop: appliedCrop,
      image: {
        image_id: image.id,
        citation: pageLabel(image),
        printed_page: image.printed_page,
        pdf_page: image.pdf_page,
        section: image.section,
        width: image.width,
        height: image.height,
        image_path: image.image_path,
        ...(Object.keys(legend).length ? { legend } : {}),
        text: image.text.length > 2500 ? `${image.text.slice(0, 2500)}…` : image.text,
      },
    };
  }

  readPages(from, to) {
    from = Number(from);
    to = to === undefined ? from : Number(to);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from) throw new Error('Invalid page range');
    if (to - from > 7) throw new Error('Read at most 8 pages per call');

    const pages = this.db.prepare(`
      SELECT pdf_page, printed_page, section, text FROM pages
      WHERE COALESCE(printed_page, pdf_page) BETWEEN ? AND ? ORDER BY pdf_page
    `).all(from, to);
    return {
      requested_pages: [from, to],
      pages: pages.map((page) => ({
        printed_page: page.printed_page,
        pdf_page: page.pdf_page,
        citation: page.printed_page !== null ? `стр. ${page.printed_page}` : `PDF-стр. ${page.pdf_page}`,
        section: page.section,
        text: page.text,
      })),
    };
  }

  getChunkContext(chunkId, before = 1, after = 1) {
    const current = this.chunksById.get(Number(chunkId));
    if (!current) throw new Error(`Chunk ${chunkId} not found`);
    before = Math.max(0, Math.min(Number(before) || 0, 3));
    after = Math.max(0, Math.min(Number(after) || 0, 3));
    const rows = this.db.prepare(`
      SELECT id, pdf_page, printed_page, section, chunk_index, text FROM chunks
      WHERE pdf_page = ? AND chunk_index BETWEEN ? AND ? ORDER BY chunk_index
    `).all(current.pdf_page, current.chunk_index - before, current.chunk_index + after);
    return {
      chunks: rows.map((chunk) => ({
        ...chunk, citation: pageLabel(chunk), is_requested_chunk: chunk.id === current.id,
      })),
    };
  }

  listSections() {
    const sections = new Map();
    for (const chunk of this.chunks) {
      if (!sections.has(chunk.section)) {
        sections.set(chunk.section, {
          section: chunk.section,
          first_printed_page: chunk.printed_page,
          last_printed_page: chunk.printed_page,
          chunks: 0,
        });
      }
      const entry = sections.get(chunk.section);
      entry.last_printed_page = chunk.printed_page;
      entry.chunks += 1;
    }
    return { sections: [...sections.values()] };
  }
}
