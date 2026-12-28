#!/usr/bin/env node
// Plugin-local stdio launcher. Works from a clean Kimi plugin managed copy.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverPath = path.join(root, 'src', 'server.js');
const localDbPath = path.join(root, 'data', 'manual.db');
const homeDbPath = process.env.XDG_DATA_HOME
  ? path.join(process.env.XDG_DATA_HOME, 'car-manual-rag', 'manual.db')
  : path.join(os.homedir(), '.local', 'share', 'car-manual-rag', 'manual.db');
const dbPath = process.env.CAR_MANUAL_RAG_DB_PATH || process.env.MANUAL_DB_PATH
  || (fs.existsSync(localDbPath) ? localDbPath : homeDbPath);

if (!fs.existsSync(path.join(root, 'node_modules', '@modelcontextprotocol'))) {
  console.error([
    'car-manual-rag: npm dependencies are not installed in this plugin copy.',
    `Run one-time setup: node "${path.join(root, 'scripts', 'setup.mjs')}" "/absolute/path/to/manual.pdf"`,
    'Then reload or restart the plugin MCP server in Kimi Work.',
  ].join('\n'));
  process.exit(2);
}

if (!fs.existsSync(dbPath)) {
  console.error([
    `car-manual-rag: index database not found at ${dbPath}.`,
    `Build it one time: node "${path.join(root, 'scripts', 'setup.mjs')}" "/absolute/path/to/manual.pdf"`,
    'Then reload or restart the plugin MCP server in Kimi Work.',
  ].join('\n'));
  process.exit(2);
}

const child = spawn(process.execPath, [serverPath], {
  env: { ...process.env, MANUAL_DB_PATH: dbPath },
  stdio: 'inherit',
});

child.on('error', (error) => {
  console.error(`car-manual-rag launcher failed: ${error.message}`);
  process.exit(1);
});
child.on('exit', (code) => process.exit(code ?? 0));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}
