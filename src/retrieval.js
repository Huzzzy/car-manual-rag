import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { DEFAULT_DB_PATH } from './config.js';
import { buildFtsQuery } from './text.js';
import { embedOne } from './embeddings.js';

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

function pageLabel(chunk) {
  return chunk.printed_page !== null
    ? `стр. ${chunk.printed_page}`
    : `PDF-стр. ${chunk.pdf_page}`;
}

export class ManualRetriever {
  constructor(dbPath = process.env.MANUAL_DB_PATH || DEFAULT_DB_PATH) {
    dbPath = dbPath || DEFAULT_DB_PATH;
    if (!fs.existsSync(dbPath)) {
      throw new Error(`Index not found: ${dbPath}. Run "npm run ingest" first.`);
    }
    this.db = new DatabaseSync(dbPath, { readOnly: true });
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
  }

  close() {
    this.db.close();
  }

  info() {
    return {
      title: process.env.MANUAL_DOCUMENT_TITLE || this.meta.document_title || 'Документ без названия',
      pdf_pages: Number(this.meta.page_count || 0),
      chunks: this.chunks.length,
      embedding_model: this.meta.model_name,
      retrieval: 'hybrid: multilingual-e5-small cosine similarity + SQLite FTS5 BM25',
      page_numbering: 'printed_page — номер, напечатанный на странице; pdf_page — страница PDF-файла',
    };
  }

  filterChunk(chunk, { page_from, page_to, section } = {}) {
    const effectivePage = chunk.printed_page ?? chunk.pdf_page;
    if (page_from !== undefined && effectivePage < page_from) return false;
    if (page_to !== undefined && effectivePage > page_to) return false;
    if (section && !chunk.section.toLocaleLowerCase('ru-RU').includes(section.toLocaleLowerCase('ru-RU'))) {
      return false;
    }
    return true;
  }

  lexicalCandidates(ftsQuery, options) {
    if (!ftsQuery) return [];
    const rows = this.db.prepare(`
      SELECT rowid AS id, bm25(chunks_fts) AS rank
      FROM chunks_fts
      WHERE chunks_fts MATCH ?
      ORDER BY rank
      LIMIT 250
    `).all(ftsQuery);

    return rows
      .map((row) => this.chunksById.get(Number(row.id)))
      .filter((chunk) => chunk && this.filterChunk(chunk, options));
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
    const ftsQuery = buildFtsQuery(query);
    const lexicalRanked = this.lexicalCandidates(ftsQuery, options);
    const lexicalRank = new Map(lexicalRanked.map((chunk, index) => [chunk.id, index + 1]));

    // Reciprocal Rank Fusion combines incomparable cosine and BM25 scales safely.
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
      note: 'Ответ давай только по найденному тексту и указывай citation. При нехватке контекста используй read_pages или get_chunk_context. Если данные противоречат опыту/оборудованию конкретного авто, скажи об этом.',
    };
  }

  readPages(from, to) {
    from = Number(from);
    to = to === undefined ? from : Number(to);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from) {
      throw new Error('Invalid page range');
    }
    if (to - from > 7) throw new Error('Read at most 8 pages per call');

    // Match printed page where available, falling back to PDF page for early unnumbered pages.
    const pages = this.db.prepare(`
      SELECT pdf_page, printed_page, section, text FROM pages
      WHERE COALESCE(printed_page, pdf_page) BETWEEN ? AND ?
      ORDER BY pdf_page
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
      SELECT id, pdf_page, printed_page, section, chunk_index, text
      FROM chunks
      WHERE pdf_page = ? AND chunk_index BETWEEN ? AND ?
      ORDER BY chunk_index
    `).all(current.pdf_page, current.chunk_index - before, current.chunk_index + after);

    return {
      chunks: rows.map((chunk) => ({
        ...chunk,
        citation: pageLabel(chunk),
        is_requested_chunk: chunk.id === current.id,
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
