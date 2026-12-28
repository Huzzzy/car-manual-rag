#!/usr/bin/env node
// Explicit one-time user-run setup. Never executed automatically by the plugin.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);

if (args.includes('--help') || args.includes('-h')) {
  console.log([
    'Usage: node scripts/setup.mjs /absolute/path/to/manual.pdf [--db /absolute/path/manual.db] [--skip-install]',
    'Installs npm dependencies (npm ci) and builds the local SQLite index.',
  ].join('\n'));
  process.exit(0);
}

let pdfArg = null;
let customDbPath = null;
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--db') {
    customDbPath = args[i + 1];
    i += 1;
  } else if (!args[i].startsWith('--') && !pdfArg) {
    pdfArg = args[i];
  }
}
const pdfPath = pdfArg || process.env.MANUAL_PDF_PATH;
const dbPath = path.resolve(customDbPath || path.join(root, 'data', 'manual.db'));

if (!pdfPath || !fs.existsSync(path.resolve(pdfPath))) {
  console.error('Provide an existing PDF path as the first argument or through MANUAL_PDF_PATH.');
  process.exit(1);
}

function run(command, commandArgs) {
  const result = spawnSync(command, commandArgs, {
    cwd: root,
    stdio: 'inherit',
    env: process.env,
    shell: process.platform === 'win32' && command === 'npm',
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${commandArgs.join(' ')} failed with exit code ${result.status}`);
  }
}

try {
  if (!args.includes('--skip-install')) run('npm', ['ci']);
  run(process.execPath, [
    path.join(root, 'src', 'ingest.js'),
    '--pdf', path.resolve(pdfPath),
    '--db', dbPath,
  ]);
  console.log('\nSetup complete. Reload/restart the car-manual-rag MCP server in Kimi Work before searching.');
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
