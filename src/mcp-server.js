import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

/** Harness-agnostic MCP server factory shared by stdio and HTTP transports. */
export function createManualMcpServer(retriever) {
  const server = new McpServer({
    name: 'car-manual-rag',
    version: '0.2.0',
  }, {
    instructions: [
      retriever.info().title || 'Локальный поиск по руководству.',
      'Для текстовых вопросов используй search_manual, при необходимости read_pages или get_chunk_context.',
      'Для вопросов о расположении деталей, схемах и фотографиях используй search_manual_images, а затем при необходимости get_manual_image с crop для увеличения.',
      'По схемам: соответствие номера и названия детали бери из легенды, положение на изображении определяй визуально. Не выдумывай линии-указатели.',
      'Опирайся только на найденный контекст, указывай printed_page/citation и не путай его с pdf_page.',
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
    description: 'Гибридный семантический и полнотекстовый поиск по тексту инструкции. Возвращает фрагменты с номерами страниц.',
    inputSchema: z.object({
      query: z.string().min(1).max(500).describe('Вопрос или поисковая фраза на русском языке'),
      limit: z.number().int().min(1).max(10).default(5).describe('Сколько наиболее релевантных чанков вернуть'),
      page_from: z.number().int().min(1).optional().describe('Нижний предел печатного номера страницы'),
      page_to: z.number().int().min(1).optional().describe('Верхний предел печатного номера страницы'),
      section: z.string().min(1).max(160).optional().describe('Фильтр по подстроке названия раздела'),
    }).strict(),
  }, async (args) => {
    try {
      return asResult(await retriever.search(args.query, args));
    } catch (error) {
      return asError(error);
    }
  });

  server.registerTool('search_manual_images', {
    description: 'Визуальный и текстовый поиск по отрендеренным страницам и схемам инструкции. Поддерживает запрос текстом, фотографией (image_path или image_base64) или их комбинацией. Возвращает найденные картинки как MCP image blocks и текст легенды.',
    inputSchema: z.object({
      query: z.string().max(500).default('').describe('Запрос текстом, например «бачок стеклоомывателя моторный отсек»'),
      query_en: z.string().max(500).optional().describe('Английский перевод запроса для CLIP text-to-image поиска; желательно указывать'),
      image_path: z.string().min(1).max(2048).optional().describe('Локальный путь к фотографии пользователя для поиска похожих страниц'),
      image_base64: z.string().max(20_000_000).optional().describe('Фотография в base64 или data URI, если локальный путь недоступен'),
      limit: z.number().int().min(1).max(5).default(3).describe('Сколько страниц-кандидатов вернуть (до 5)'),
      include_images: z.boolean().default(true).describe('Прикрепить ли найденные страницы как image-блоки MCP'),
      page_from: z.number().int().min(1).optional().describe('Нижний предел печатного номера страницы'),
      page_to: z.number().int().min(1).optional().describe('Верхний предел печатного номера страницы'),
      section: z.string().min(1).max(160).optional().describe('Фильтр по подстроке названия раздела'),
    }).strict(),
  }, async (args) => {
    try {
      const payload = await retriever.searchImages(args);
      const content = [{ type: 'text', text: JSON.stringify(payload, null, 2) }];
      if (args.include_images) {
        for (const item of payload.results) {
          const rendered = await retriever.renderImage(item.image_id, { max_width: 1800 });
          content.push({ type: 'image', data: rendered.data_base64, mimeType: rendered.mime_type });
        }
      }
      return { content, structuredContent: payload };
    } catch (error) {
      return asError(error);
    }
  });

  server.registerTool('get_manual_image', {
    description: 'Вернуть отрендеренную страницу инструкции целиком или увеличенную часть через crop в нормализованных координатах 0..1. Используй для трассировки тонких линий-указателей и проверки мелких подписей.',
    inputSchema: z.object({
      image_id: z.number().int().min(1).describe('image_id из результата search_manual_images'),
      crop: z.object({
        x: z.number().min(0).max(1),
        y: z.number().min(0).max(1),
        width: z.number().min(0.001).max(1),
        height: z.number().min(0.001).max(1),
      }).optional().describe('Нормализованная область: x,y — левый верхний угол, width,height — размер в долях страницы'),
      max_width: z.number().int().min(256).max(2600).default(1800).describe('Максимальная ширина результата в пикселях'),
    }).strict(),
  }, async (args) => {
    try {
      const rendered = await retriever.renderImage(args.image_id, args);
      const payload = {
        ...rendered.image,
        output_width: rendered.output_width,
        output_height: rendered.output_height,
        applied_crop: rendered.applied_crop,
      };
      return {
        content: [
          { type: 'text', text: JSON.stringify(payload, null, 2) },
          { type: 'image', data: rendered.data_base64, mimeType: rendered.mime_type },
        ],
        structuredContent: payload,
      };
    } catch (error) {
      return asError(error);
    }
  });

  server.registerTool('read_pages', {
    description: 'Прочитать текст страниц инструкции целиком. Не более 8 страниц за вызов.',
    inputSchema: z.object({
      from: z.number().int().min(1).describe('Первая печатная страница'),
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
    description: 'Получить соседние текстовые чанки на той же странице вокруг результата search_manual.',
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
    description: 'Показать разделы инструкции и диапазоны страниц.',
    inputSchema: z.object({}).strict(),
  }, async () => asResult(retriever.listSections()));

  server.registerTool('manual_info', {
    description: 'Сведения об индексе, количестве страниц и текстовых/графических данных.',
    inputSchema: z.object({}).strict(),
  }, async () => asResult(retriever.info()));

  return server;
}
