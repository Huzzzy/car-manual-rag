import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ManualRetriever } from '../src/retrieval.js';
import { startHttpMcpServer } from '../src/http-server.js';
import { PROJECT_ROOT } from '../src/config.js';

const queries = [
  { query: 'Какое давление должно быть в шинах?', pages: [112, 214] },
  { query: 'Какой бензин заливать и сколько литров бак?', pages: [113, 225] },
  { query: 'Как включить омыватель стекла и дворники?', pages: [55, 56, 57] },
  { query: 'Что делать, если двигатель не заводится?', pages: [26, 102, 189] },
  { query: 'Как работает адаптивный круиз-контроль?', pages: [121, 125, 129] },
  { query: 'Можно ли буксовать автомобиль с коробкой автомат?', pages: [190] },
  { query: 'Как настроить слепые зоны и помощь при смене полосы?', pages: [154, 155] },
  { query: 'Где находится аккумулятор и как прикурить?', pages: [189, 211] },
];

console.log('1/2 Direct retrieval quality checks');
const retriever = new ManualRetriever();
try {
  for (const { query, pages } of queries) {
    const result = await retriever.search(query, { limit: 5 });
    assert.equal(result.results.length, 5, `No results for: ${query}`);
    assert.ok(result.results.every((item) => item.text.length > 50));
    assert.ok(
      result.results.some((item) => pages.includes(item.printed_page)),
      `Expected one of pages ${pages.join(', ')} in top 5 for: ${query}`,
    );
    console.log(`\nQUERY: ${query}`);
    for (const item of result.results.slice(0, 3)) {
      console.log(`  ${item.citation} | hybrid=${item.score} semantic=${item.semantic_score} | ${item.section}`);
      console.log(`  ${item.text.slice(0, 220)}...`);
    }
  }

  const fuel = await retriever.search('Какой бензин заливать и сколько литров бак?', { limit: 5 });
  assert.ok(fuel.results.some((item) => /не менее 92/.test(item.text) && /45 л/.test(item.text)));
  const filtered = await retriever.search('заправка топлива', { page_from: 113, page_to: 114, limit: 5 });
  assert.ok(filtered.results.every((item) => item.printed_page >= 113 && item.printed_page <= 114));

  const page = retriever.readPages(14, 14);
  assert.ok(page.pages.length >= 1);
  const context = retriever.getChunkContext(retriever.chunks[0].id, 0, 1);
  assert.ok(context.chunks.length >= 1);
} finally {
  retriever.close();
}

console.log('\n2/2 Real MCP stdio protocol test');
const serverPath = path.join(PROJECT_ROOT, 'src', 'server.js');
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [serverPath],
  cwd: PROJECT_ROOT,
  stderr: 'pipe',
});
const client = new Client({ name: 'smoke-test', version: '1.0.0' });
try {
  await client.connect(transport);
  const tools = await client.listTools();
  const names = tools.tools.map((tool) => tool.name);
  assert.deepEqual(
    names.sort(),
    ['get_chunk_context', 'list_manual_sections', 'manual_info', 'read_pages', 'search_manual'].sort(),
  );

  const response = await client.callTool({
    name: 'search_manual',
    arguments: { query: 'какой бензин и объём топливного бака', limit: 3 },
  });
  assert.notEqual(response.isError, true);
  const payload = JSON.parse(response.content[0].text);
  assert.equal(payload.results.length, 3);
  console.log('MCP tools/list OK, MCP tools/call search_manual OK');
  console.log('Top MCP result:', payload.results[0].citation, payload.results[0].text.slice(0, 240));

  const pagesResponse = await client.callTool({
    name: 'read_pages',
    arguments: { from: 98, to: 98 },
  });
  assert.notEqual(pagesResponse.isError, true);
} finally {
  await client.close();
}

console.log('\n3/3 Streamable HTTP MCP transport test');
const httpInstance = await startHttpMcpServer({ port: 0, host: '127.0.0.1' });
const httpTransport = new StreamableHTTPClientTransport(new URL(httpInstance.url));
const httpClient = new Client({ name: 'http-smoke-test', version: '1.0.0' });
try {
  await httpClient.connect(httpTransport);
  const response = await httpClient.callTool({
    name: 'search_manual',
    arguments: { query: 'объём топливного бака и октановое число', limit: 3 },
  });
  assert.notEqual(response.isError, true);
  const payload = JSON.parse(response.content[0].text);
  assert.ok(payload.results.some((item) => /не менее 92/.test(item.text)));
  console.log('HTTP MCP connect and tools/call OK:', httpInstance.url);
} finally {
  await httpClient.close();
  await httpInstance.close();
}

console.log('\nAll smoke tests passed (retrieval + stdio + Streamable HTTP).');
