import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

/**
 * Harness-agnostic MCP server factory.
 * It has no dependency on a particular agent, client, config directory or transport.
 */
export function createManualMcpServer(retriever) {
  const server = new McpServer({
    name: 'car-manual-rag',
    version: '1.0.0',
  }, {
    instructions: [
      retriever.info().title || 'Локальный поиск по автомобильной инструкции.',
      'Для ответов о автомобиле сначала вызывай search_manual, затем при необходимости read_pages или get_chunk_context.',
      'Опирайся только на возвращённый текст, ссылайся на printed_page/citation и не выдумывай отсутствующие значения.',
      'Номер страницы PDF-файла может отличаться от напечатанного номера.',
    ].join(' '),
  });

  const asResult = (payload) => ({
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  });

  const asError = (error) => ({
    content: [{
      type: 'text',
      text: `Ошибка: ${error instanceof Error ? error.message : String(error)}`,
    }],
    isError: true,
  });

  server.registerTool('search_manual', {
    description: 'Гибридный семантический и полнотекстовый поиск по инструкции. Возвращает фрагменты с номерами страниц. Основной инструмент для ответов на вопросы об автомобиле.',
    inputSchema: z.object({
      query: z.string().min(1).max(500).describe('Вопрос или поисковая фраза на русском языке'),
      limit: z.number().int().min(1).max(10).default(5).describe('Сколько наиболее релевантных чанков вернуть'),
      page_from: z.number().int().min(1).optional().describe('Опциональный нижний предел печатного номера страницы'),
      page_to: z.number().int().min(1).optional().describe('Опциональный верхний предел печатного номера страницы'),
      section: z.string().min(1).max(160).optional().describe('Опциональный фильтр по подстроке названия раздела'),
    }).strict(),
  }, async (args) => {
    try {
      return asResult(await retriever.search(args.query, args));
    } catch (error) {
      return asError(error);
    }
  });

  server.registerTool('read_pages', {
    description: 'Прочитать страницы инструкции целиком, когда найденного фрагмента недостаточно. Не более 8 страниц за вызов.',
    inputSchema: z.object({
      from: z.number().int().min(1).describe('Первая печатная страница (для начала PDF без печатной нумерации — страница PDF)'),
      to: z.number().int().min(1).optional().describe('Последняя печатная страница включительно; по умолчанию равна from'),
    }).strict(),
  }, async ({ from, to }) => {
    try {
      return asResult(retriever.readPages(from, to));
    } catch (error) {
      return asError(error);
    }
  });

  server.registerTool('get_chunk_context', {
    description: 'Получить соседние чанки на той же странице вокруг результата search_manual.',
    inputSchema: z.object({
      chunk_id: z.number().int().min(1).describe('chunk_id из результата search_manual'),
      before: z.number().int().min(0).max(3).default(1),
      after: z.number().int().min(0).max(3).default(1),
    }).strict(),
  }, async ({ chunk_id, before, after }) => {
    try {
      return asResult(retriever.getChunkContext(chunk_id, before, after));
    } catch (error) {
      return asError(error);
    }
  });

  server.registerTool('list_manual_sections', {
    description: 'Показать разделы инструкции и диапазоны страниц. Полезно, чтобы затем ограничить поиск разделом.',
    inputSchema: z.object({}).strict(),
  }, async () => asResult(retriever.listSections()));

  server.registerTool('manual_info', {
    description: 'Сведения об индексе, количестве страниц и способе поиска.',
    inputSchema: z.object({}).strict(),
  }, async () => asResult(retriever.info()));

  return server;
}
