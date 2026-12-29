import { fileURLToPath } from 'node:url';
import path from 'node:path';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));

export const PROJECT_ROOT = projectRoot;
export const DEFAULT_PDF_PATH = process.env.MANUAL_PDF_PATH || path.join(projectRoot, 'documents', 'x50-plus-manual.pdf');
export const DEFAULT_DB_PATH = path.join(projectRoot, 'data', 'manual.db');
export const MODEL_CACHE_DIR = path.join(projectRoot, '.cache', 'models');
export const MODEL_NAME = process.env.EMBEDDING_MODEL || 'Xenova/multilingual-e5-small';
export const EMBEDDING_DIMS = 384;
export const VISION_MODEL_NAME = process.env.VISION_MODEL || 'Xenova/clip-vit-base-patch32';
export const VISION_EMBEDDING_DIMS = 512;
export const PDF_RENDER_SCALE = 2.5;
export const PDF_IMAGE_QUALITY = 90;
export const CHUNK_SIZE = 1200;
export const CHUNK_OVERLAP = 180;

/**
 * Folder name for rendered page images next to a database file.
 * Default manual.db keeps legacy `page-images/`; other databases get their own
 * `<db-basename>-page-images/` so multiple manuals can share one directory safely.
 */
export function pageImagesDirName(dbPath) {
  const baseName = path.basename(dbPath).replace(/\.db$/i, '') || 'manual';
  return baseName === 'manual' ? 'page-images' : `${baseName}-page-images`;
}
