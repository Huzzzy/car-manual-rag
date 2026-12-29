import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_DB_PATH,
  DEFAULT_PDF_PATH,
  EMBEDDING_DIMS,
  MODEL_NAME,
  PROJECT_ROOT,
  VISION_EMBEDDING_DIMS,
  VISION_MODEL_NAME,
  CHUNK_OVERLAP,
  CHUNK_SIZE,
  pageImagesDirName,
} from './config.js';
import { analyzePage, chunkText, parseTocEntries, resolveDocumentTitle } from './text.js';
import { createSchema } from './db.js';
import { embedBatch } from './embeddings.js';
import { embedClipImages } from './vision.js';

function pythonExecutable() {
  const localPython = process.platform === 'win32'
    ? path.join(PROJECT_ROOT, '.venv', 'Scripts', 'python.exe')
    : path.join(PROJECT_ROOT, '.venv', 'bin', 'python');
  return process.env.PYTHON || (fs.existsSync(localPython) ? localPython : 'python');
}

function extractPdf(pdfPath) {
  const temporaryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'manual-rag-'));
  const jsonPath = path.join(temporaryDir, 'pages.json');
  const imagesDir = path.join(temporaryDir, 'images');
  try {
    const result = spawnSync(
      pythonExecutable(),
      [path.join(PROJECT_ROOT, 'scripts', 'extract_pdf.py'), pdfPath, jsonPath, imagesDir],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 20 * 1024 * 1024 },
    );
    if (result.status !== 0) {
      throw new Error(
        `PDF extraction/rendering failed (install requirements.txt with pypdf, pypdfium2 and Pillow):\n${result.stderr || result.stdout}`,
      );
    }
    return { data: JSON.parse(fs.readFileSync(jsonPath, 'utf8')), temporaryDir };
  } catch (error) {
    fs.rmSync(temporaryDir, { recursive: true, force: true });
    throw error;
  }
}

function vectorToBlob(vector) {
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
}

export async function buildIndex({ pdfPath = DEFAULT_PDF_PATH, dbPath = DEFAULT_DB_PATH } = {}) {
  pdfPath = path.resolve(pdfPath);
  dbPath = path.resolve(dbPath);
  if (!fs.existsSync(pdfPath)) throw new Error(`PDF not found: ${pdfPath}`);

  console.log(`Extracting text and rendering pages from ${pdfPath}`);
  const extraction = extractPdf(pdfPath);
  const extracted = extraction.data;
  const documentTitle = resolveDocumentTitle({
    pdfTitle: extracted.document_title,
    filePath: pdfPath,
    envTitle: process.env.MANUAL_DOCUMENT_TITLE,
  });
  let stagingImages = null;

  try {
    let previousPrinted = null;
    let previousSection = 'Общие сведения';
    const pages = extracted.pages.map(({ pdf_page, raw_text, render_path, width, height }) => {
      const analyzed = analyzePage(raw_text, previousPrinted, previousSection);
      previousPrinted = analyzed.printed_page;
      previousSection = analyzed.section;
      return { pdf_page, render_path, width, height, ...analyzed };
    });

    const tocSource = extracted.pages.find(({ raw_text }) => (raw_text || '').includes('Содержание'))?.raw_text || '';
    const tocEntries = parseTocEntries(tocSource);
    if (tocEntries.length) {
      for (const page of pages) {
        if (page.printed_page === null) continue;
        const matches = tocEntries.filter((entry) => entry.page <= page.printed_page);
        if (matches.length) page.section = matches[matches.length - 1].title;
      }
    }

    const chunks = [];
    for (const page of pages) {
      chunkText(page.text, CHUNK_SIZE, CHUNK_OVERLAP).forEach((text, chunkIndex) => {
        chunks.push({
          pdf_page: page.pdf_page,
          printed_page: page.printed_page,
          section: page.section,
          chunk_index: chunkIndex,
          text,
        });
      });
    }

    const chunkVectors = [];
    for (let start = 0; start < chunks.length; start += 16) {
      const batch = chunks.slice(start, start + 16);
      const vectors = await embedBatch(batch.map((chunk) => `Раздел: ${chunk.section}. ${chunk.text}`), 'passage');
      chunkVectors.push(...vectors);
      process.stdout.write(`\rEmbedding text chunks: ${Math.min(start + 16, chunks.length)}/${chunks.length}`);
    }
    console.log('');

    const imagePaths = pages.map((page) => page.render_path);
    console.log('Computing CLIP vectors for page images...');
    const clipVectors = await embedClipImages(imagePaths, imagePaths[0]);
    const imageTextVectors = await embedBatch(
      pages.map((page) => `Раздел: ${page.section}. ${page.text}`.slice(0, 6000)),
      'passage',
    );

    const imagesDirName = pageImagesDirName(dbPath);
    stagingImages = path.join(path.dirname(dbPath), `.${imagesDirName}-stage-${process.pid}`);
    fs.rmSync(stagingImages, { recursive: true, force: true });
    fs.mkdirSync(stagingImages, { recursive: true });
    for (const page of pages) {
      fs.copyFileSync(page.render_path, path.join(stagingImages, path.basename(page.render_path)));
    }

    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const temporaryDb = `${dbPath}.tmp-${process.pid}`;
    fs.rmSync(temporaryDb, { force: true });

    const db = new DatabaseSync(temporaryDb);
    try {
      createSchema(db);
      const metaInsert = db.prepare('INSERT INTO meta(key, value) VALUES (?, ?)');
      const meta = {
        source_pdf: pdfPath,
        document_title: documentTitle,
        model_name: MODEL_NAME,
        embedding_dims: String(EMBEDDING_DIMS),
        vision_model: VISION_MODEL_NAME,
        vision_embedding_dims: String(VISION_EMBEDDING_DIMS),
        created_at: new Date().toISOString(),
        page_count: String(pages.length),
        image_count: String(pages.length),
      };
      for (const [key, value] of Object.entries(meta)) metaInsert.run(key, value);

      const insertPage = db.prepare('INSERT INTO pages(pdf_page, printed_page, section, text) VALUES (?, ?, ?, ?)');
      const insertChunk = db.prepare(`
        INSERT INTO chunks(pdf_page, printed_page, section, chunk_index, text, embedding)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      const insertFts = db.prepare('INSERT INTO chunks_fts(rowid, text, section) VALUES (?, ?, ?)');
      const insertImage = db.prepare(`
        INSERT INTO page_images(pdf_page, printed_page, section, image_path, width, height, text, clip_embedding, text_embedding)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insertImageFts = db.prepare('INSERT INTO page_images_fts(rowid, text, section) VALUES (?, ?, ?)');

      db.exec('BEGIN');
      try {
        for (const page of pages) insertPage.run(page.pdf_page, page.printed_page, page.section, page.text);

        chunks.forEach((chunk, index) => {
          const result = insertChunk.run(
            chunk.pdf_page, chunk.printed_page, chunk.section, chunk.chunk_index, chunk.text, vectorToBlob(chunkVectors[index]),
          );
          insertFts.run(result.lastInsertRowid, chunk.text, chunk.section);
        });

        pages.forEach((page, index) => {
          const relativeImage = path.posix.join(imagesDirName, path.basename(page.render_path));
          const result = insertImage.run(
            page.pdf_page,
            page.printed_page,
            page.section,
            relativeImage,
            page.width,
            page.height,
            page.text,
            vectorToBlob(clipVectors[index]),
            vectorToBlob(imageTextVectors[index]),
          );
          insertImageFts.run(result.lastInsertRowid, page.text, page.section);
        });
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    } finally {
      db.close();
    }

    const finalImages = path.join(path.dirname(dbPath), imagesDirName);
    fs.rmSync(finalImages, { recursive: true, force: true });
    fs.renameSync(stagingImages, finalImages);
    stagingImages = null;
    fs.renameSync(temporaryDb, dbPath);

    const numbered = pages.filter((page) => page.printed_page !== null).length;
    console.log(`Index ready: ${dbPath}`);
    console.log(`Page images: ${finalImages}`);
    console.log(`${pages.length} PDF pages, ${numbered} with printed numbers, ${chunks.length} text chunks, ${clipVectors.length} image vectors`);
  } finally {
    fs.rmSync(extraction.temporaryDir, { recursive: true, force: true });
    if (stagingImages) fs.rmSync(stagingImages, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const args = process.argv.slice(2);
  const pdfIndex = args.indexOf('--pdf');
  const dbIndex = args.indexOf('--db');
  const pdfPath = pdfIndex >= 0 ? args[pdfIndex + 1] : process.env.MANUAL_PDF_PATH || DEFAULT_PDF_PATH;
  const dbPath = dbIndex >= 0 ? args[dbIndex + 1] : process.env.MANUAL_DB_PATH || DEFAULT_DB_PATH;

  buildIndex({ pdfPath, dbPath }).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
