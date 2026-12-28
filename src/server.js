#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ManualRetriever } from './retrieval.js';
import { createManualMcpServer } from './mcp-server.js';

const retriever = new ManualRetriever(process.env.MANUAL_DB_PATH);
const server = createManualMcpServer(retriever);
let closing = false;

async function shutdown() {
  if (closing) return;
  closing = true;
  try {
    await server.close();
  } finally {
    retriever.close();
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error('car-manual-rag MCP server started (stdio)');
