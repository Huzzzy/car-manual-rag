export function createSchema(db) {
  db.exec(`
    PRAGMA journal_mode = DELETE;

    CREATE TABLE meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE pages (
      pdf_page INTEGER PRIMARY KEY,
      printed_page INTEGER,
      section TEXT NOT NULL,
      text TEXT NOT NULL
    );

    CREATE TABLE chunks (
      id INTEGER PRIMARY KEY,
      pdf_page INTEGER NOT NULL,
      printed_page INTEGER,
      section TEXT NOT NULL,
      chunk_index INTEGER NOT NULL,
      text TEXT NOT NULL,
      embedding BLOB NOT NULL
    );

    CREATE INDEX idx_chunks_printed_page ON chunks(printed_page);
    CREATE INDEX idx_chunks_pdf_page ON chunks(pdf_page);

    CREATE TABLE page_images (
      id INTEGER PRIMARY KEY,
      pdf_page INTEGER NOT NULL UNIQUE,
      printed_page INTEGER,
      section TEXT NOT NULL,
      image_path TEXT NOT NULL,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      text TEXT NOT NULL,
      clip_embedding BLOB NOT NULL,
      text_embedding BLOB NOT NULL
    );

    CREATE INDEX idx_page_images_printed_page ON page_images(printed_page);

    CREATE VIRTUAL TABLE chunks_fts USING fts5(
      text,
      section,
      content = 'chunks',
      content_rowid = 'id',
      tokenize = 'unicode61 remove_diacritics 2'
    );

    CREATE VIRTUAL TABLE page_images_fts USING fts5(
      text,
      section,
      content = 'page_images',
      content_rowid = 'id',
      tokenize = 'unicode61 remove_diacritics 2'
    );
  `);
}
