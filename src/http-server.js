#!/usr/bin/env node
import http from 'node:http';
import path from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ManualRetriever } from './retrieval.js';
import { createManualMcpServer } from './mcp-server.js';

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Request body is too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : undefined);
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendRpcError(res, status, message) {
  if (res.headersSent) return;
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    jsonrpc: '2.0',
    error: { code: -32603, message },
    id: null,
  }));
}

export async function startHttpMcpServer({
  port = Number(process.env.MCP_HTTP_PORT || 3210),
  host = process.env.MCP_HTTP_HOST || '127.0.0.1',
  dbPath = process.env.MANUAL_DB_PATH,
} = {}) {
  const retriever = new ManualRetriever(dbPath);
  let closed = false;

  const httpServer = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (url.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, name: 'car-manual-rag' }));
      return;
    }
    if (url.pathname !== '/mcp') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Use /mcp for MCP or /health for healthcheck' }));
      return;
    }

    // Stateless mode works with stateless and session-optional MCP HTTP clients.
    // One McpServer + transport pair is created per request and closed afterwards.
    let transport;
    let server;
    try {
      if (req.method !== 'POST') {
        res.writeHead(405, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          error: { code: -32000, message: 'Method not allowed. Use POST /mcp.' },
          id: null,
        }));
        return;
      }

      const body = await readJsonBody(req);
      transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      server = createManualMcpServer(retriever);
      await server.connect(transport);
      res.on('close', () => {
        transport.close().catch(() => {});
        server.close().catch(() => {});
      });
      await transport.handleRequest(req, res, body);
    } catch (error) {
      console.error('MCP HTTP request failed:', error);
      if (transport) await transport.close().catch(() => {});
      if (server) await server.close().catch(() => {});
      sendRpcError(res, 500, 'Internal MCP server error');
    }
  });

  await new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, host, resolve);
  });

  const address = httpServer.address();
  const url = `http://${host}:${address.port}/mcp`;

  return {
    url,
    async close() {
      if (closed) return;
      closed = true;
      await new Promise((resolve, reject) => {
        httpServer.close((error) => (error ? reject(error) : resolve()));
      });
      retriever.close();
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const instance = await startHttpMcpServer();
  console.log(`car-manual-rag MCP Streamable HTTP listening at ${instance.url}`);

  const shutdown = async () => {
    await instance.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
