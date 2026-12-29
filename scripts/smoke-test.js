import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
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
  assert.equal(retriever.info().page_images, 235);
  assert.notEqual(retriever.info().title, 'Документ без названия');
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

  const visual = await retriever.searchImages({
    query: 'бачок стеклоомывателя моторный отсек',
    query_en: 'engine compartment washer fluid reservoir',
    limit: 5,
  });
  assert.ok(visual.results.some((item) => item.printed_page === 14), 'Expected motor compartment page 14 in visual top 5');
  const motorPage = visual.results.find((item) => item.printed_page === 14);
  assert.match(motorPage.text, /Бачок стеклоомывателя/);
  assert.equal(motorPage.legend['8'], 'Бачок стеклоомывателя');
  assert.deepEqual(Object.keys(motorPage.legend), ['1', '2', '3', '4', '5', '6', '7', '8']);
  const sameImage = await retriever.searchImages({ image_path: motorPage.image_path, limit: 5 });
  assert.equal(sameImage.results[0].printed_page, 14, 'Image-to-image self match should find page 14 first');
  const combined = await retriever.searchImages({
    image_path: motorPage.image_path, query: 'стеклоомыватель', limit: 5,
  });
  assert.equal(combined.results[0].printed_page, 14, 'Image-led combined search must keep page 14 first');
  const base64Image = await retriever.searchImages({
    image_base64: fs.readFileSync(motorPage.image_path).toString('base64'), limit: 1,
  });
  assert.equal(base64Image.results[0].printed_page, 14, 'base64 image query should work');
  const keyButtons = await retriever.searchImages({
    query: 'смарт-ключ кнопки дистанционный запуск',
    query_en: 'car smart key buttons diagram',
    limit: 3,
  });
  assert.equal(keyButtons.results[0].printed_page, 15, 'Key buttons query should rank page 15 first, not battery page');
  const crop = await retriever.renderImage(motorPage.image_id, {
    crop: { x: 0.08, y: 0.1, width: 0.84, height: 0.58 },
    max_width: 1400,
  });
  assert.ok(crop.data_base64.length > 10000);
  assert.ok(fs.existsSync(crop.output_image_path), 'renderImage must save crop JPG to output_image_path');
  assert.ok(fs.statSync(crop.output_image_path).size > 10000);
  assert.equal(retriever.findImageByPrintedPage(14).id, motorPage.image_id);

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
    [
      'get_chunk_context', 'get_manual_image', 'list_manual_sections', 'manual_info',
      'read_pages', 'search_manual', 'search_manual_images',
    ].sort(),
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

  const imageResponse = await client.callTool({
    name: 'search_manual_images',
    arguments: {
      query: 'бачок стеклоомывателя моторный отсек',
      query_en: 'engine compartment washer fluid reservoir',
      limit: 3,
    },
  });
  assert.notEqual(imageResponse.isError, true);
  const imagePayload = JSON.parse(imageResponse.content.find((part) => part.type === 'text').text);
  assert.ok(imagePayload.results.some((item) => item.printed_page === 14));
  assert.ok(imagePayload.results.every((item) => fs.existsSync(item.output_image_path)));
  assert.equal(imageResponse.content.filter((part) => part.type === 'image').length, 3);
  const firstId = imagePayload.results[0].image_id;
  const cropResponse = await client.callTool({
    name: 'get_manual_image',
    arguments: { image_id: firstId, crop: { x: 0.1, y: 0.1, width: 0.5, height: 0.4 } },
  });
  assert.notEqual(cropResponse.isError, true);
  assert.equal(cropResponse.content.filter((part) => part.type === 'image').length, 1);
  const cropPayload = JSON.parse(cropResponse.content.find((part) => part.type === 'text').text);
  assert.ok(fs.existsSync(cropPayload.output_image_path), 'MCP get_manual_image must return saved crop path');

  const byPageResponse = await client.callTool({
    name: 'get_manual_image',
    arguments: { printed_page: 15 },
  });
  assert.notEqual(byPageResponse.isError, true);
  const byPagePayload = JSON.parse(byPageResponse.content.find((part) => part.type === 'text').text);
  assert.equal(byPagePayload.printed_page, 15);
  assert.equal(byPagePayload.legend['4'], 'Кнопка дистанционного запуска двигателя/определения местоположения автомобиля');
  assert.ok(fs.existsSync(byPagePayload.output_image_path));

  const invalidImageResponse = await client.callTool({
    name: 'get_manual_image',
    arguments: {},
  });
  assert.equal(invalidImageResponse.isError, true);

  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-output-test-'));
  try {
    const customDirResponse = await client.callTool({
      name: 'search_manual_images',
      arguments: { query: 'смарт-ключ кнопки дистанционный запуск', limit: 1, include_images: false, output_dir: tmpOut },
    });
    assert.notEqual(customDirResponse.isError, true);
    const customDirPayload = JSON.parse(customDirResponse.content.find((part) => part.type === 'text').text);
    assert.ok(customDirPayload.results[0].output_image_path.startsWith(tmpOut));
    assert.ok(fs.existsSync(customDirPayload.results[0].output_image_path));

    const customPath = path.join(tmpOut, 'nested', 'key-crop.jpg');
    const customPathResponse = await client.callTool({
      name: 'get_manual_image',
      arguments: { printed_page: 15, crop: { x: 0.1, y: 0.64, width: 0.38, height: 0.24 }, output_path: customPath },
    });
    assert.notEqual(customPathResponse.isError, true);
    const customPathPayload = JSON.parse(customPathResponse.content.find((part) => part.type === 'text').text);
    assert.equal(customPathPayload.output_image_path, customPath);
    assert.ok(fs.existsSync(customPath));
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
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

console.log('\nAll smoke tests passed (text + images retrieval, stdio with image blocks, Streamable HTTP).');
