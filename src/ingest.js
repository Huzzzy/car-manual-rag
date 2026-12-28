import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CHUNK_OVERLAP,
  CHUNK_SIZE,
  DEFAULT_DB_PATH,
  DEFAULT_PDF_PATH,
  EMBEDDING_DIMS,
  MODEL_NAME,
  PROJECT_ROOT,
} from './config.js';
import { analyzePage, chunkText, parseTocEntries, resolveDocumentTitle } from './text.js';
import { createSchema } from './db.js';
import { embedBatch } from './embeddings.js';

function extractPdf(pdfPath) {
  const temporaryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'manual-rag-'));
  const jsonPath = path.join(temporaryDir, 'pages.json');
  try {
    const result = spawnSync(
      process.env.PYTHON || 'python',
      [path.join(PROJECT_ROOT, 'scripts', 'extract_pdf.py'), pdfPath, jsonPath],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 20 * 1024 * 1024 },
    );
    if (result.status !== 0) {
      throw new Error(`PDF extraction failed (pypdf is required):\n${result.stderr || result.stdout}`);
    }
    return JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  } finally {
    fs.rmSync(temporaryDir, { recursive: true, force: true });
  }
}

function vectorToBlob(vector) {
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
}

export async function buildIndex({ pdfPath = DEFAULT_PDF_PATH, dbPath = DEFAULT_DB_PATH } = {}) {
  pdfPath = path.resolve(pdfPath);
  dbPath = path.resolve(dbPath);
  if (!fs.existsSync(pdfPath)) throw new Error(`PDF not found: ${pdfPath}`);

  console.log(`Extracting text from ${pdfPath}`);
  const extracted = extractPdf(pdfPath);
  const documentTitle = resolveDocumentTitle({
    pdfTitle: extracted.document_title,
    filePath: pdfPath,
    envTitle: process.env.MANUAL_DOCUMENT_TITLE,
  });

  let previousPrinted = null;
  let previousSection = 'Общие сведения';
  const pages = extracted.pages.map(({ pdf_page, raw_text }) => {
    const analyzed = analyzePage(raw_text, previousPrinted, previousSection);
    previousPrinted = analyzed.printed_page;
    previousSection = analyzed.section;
    return { pdf_page, ...analyzed };
  });

  // Running headers are not consistent on every page. The TOC gives much cleaner topic names.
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
    const pieces = chunkText(page.text, CHUNK_SIZE, CHUNK_OVERLAP);
    pieces.forEach((text, chunkIndex) => {
      chunks.push({
        pdf_page: page.pdf_page,
        printed_page: page.printed_page,
        section: page.section,
        chunk_index: chunkIndex,
        text,
      });
    });
  }

  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const temporaryDb = `${dbPath}.tmp-${process.pid}`;
  fs.rmSync(temporaryDb, { force: true });

  const db = new DatabaseSync(temporaryDb);
  try {
    createSchema(db);
    db.prepare('INSERT INTO meta(key, value) VALUES (?, ?)').run('source_pdf', pdfPath);
    db.prepare('INSERT INTO meta(key, value) VALUES (?, ?)').run('document_title', documentTitle);
    db.prepare('INSERT INTO meta(key, value) VALUES (?, ?)').run('model_name', MODEL_NAME);
    db.prepare('INSERT INTO meta(key, value) VALUES (?, ?)').run('embedding_dims', String(EMBEDDING_DIMS));
    db.prepare('INSERT INTO meta(key, value) VALUES (?, ?)').run('created_at', new Date().toISOString());
    db.prepare('INSERT INTO meta(key, value) VALUES (?, ?)').run('page_count', String(pages.length));

    const insertPage = db.prepare(
      'INSERT INTO pages(pdf_page, printed_page, section, text) VALUES (?, ?, ?, ?)',
    );
    const insertChunk = db.prepare(`
      INSERT INTO chunks(pdf_page, printed_page, section, chunk_index, text, embedding)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const insertFts = db.prepare(
      'INSERT INTO chunks_fts(rowid, text, section) VALUES (?, ?, ?)',
    );

    db.exec('BEGIN');
    try {
      for (const page of pages) {
        insertPage.run(page.pdf_page, page.printed_page, page.section, page.text);
      }

      const batchSize = 16;
      for (let start = 0; start < chunks.length; start += batchSize) {
        const batch = chunks.slice(start, start + batchSize);
        const texts = batch.map((chunk) => `Раздел: ${chunk.section}. ${chunk.text}`);
        const vectors = await embedBatch(texts, 'passage');

        vectors.forEach((vector, offset) => {
          const chunk = batch[offset];
          const result = insertChunk.run(
            chunk.pdf_page,
            chunk.printed_page,
            chunk.section,
            chunk.chunk_index,
            chunk.text,
            vectorToBlob(vector),
          );
          insertFts.run(result.lastInsertRowid, chunk.text, chunk.section);
        });

        const done = Math.min(start + batchSize, chunks.length);
        process.stdout.write(`\rEmbedding chunks: ${done}/${chunks.length}`);
      }
      db.exec('COMMIT');
      console.log('');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    db.close();
  }

  fs.renameSync(temporaryDb, dbPath);
  const numbered = pages.filter((page) => page.printed_page !== null).length;
  console.log(`Index ready: ${dbPath}`);
  console.log(`${pages.length} PDF pages, ${numbered} with detected printed numbers, ${chunks.length} chunks`);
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
