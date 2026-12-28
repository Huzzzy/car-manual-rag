import { fileURLToPath } from 'node:url';
import path from 'node:path';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));

export const PROJECT_ROOT = projectRoot;
export const DEFAULT_PDF_PATH = process.env.MANUAL_PDF_PATH || path.join(projectRoot, 'documents', 'x50-plus-manual.pdf');
export const DEFAULT_DB_PATH = path.join(projectRoot, 'data', 'manual.db');
export const MODEL_CACHE_DIR = path.join(projectRoot, '.cache', 'models');
export const MODEL_NAME = process.env.EMBEDDING_MODEL || 'Xenova/multilingual-e5-small';
export const EMBEDDING_DIMS = 384;
export const CHUNK_SIZE = 1200;
export const CHUNK_OVERLAP = 180;
