import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import path from 'node:path';
import { z } from 'zod';

/** Harness-agnostic MCP server factory shared by stdio and HTTP transports. */
export function createManualMcpServer(retriever) {
  const server = new McpServer({
    name: 'car-manual-rag',
    version: '0.2.5',
  }, {
    instructions: [
      retriever.info().title || 'Локальный поиск по руководству.',
      'Главное правило выбора формата ответа: если вопрос про физическое действие («как отодвинуть сиденье», «как удалённо завести», «как открыть капот», «как заменить лампу»), про расположение («где бачок/предохранитель/кнопка/рычаг») или про внешний вид («как выглядит значок/деталь», «покажи») — сначала визуализируй: найди схему через search_manual_images (или страницу через get_manual_image по printed_page) и СРАЗУ в первом ответе вставь картинку пользователю через Markdown ![описание](output_image_path) вместе с короткими шагами и ссылкой на стр. N. Не отвечай простынёй текста с вопросом «показать схему?» в конце.',
      'НЕ прикрепляй картинки без явной просьбы к вопросам о характеристиках и значениях (какой бензин/масло лить, объём бака, давление в шинах, мощность) и к вопросам о принципе работы («принцип работы ICC», «как работает Auto Hold», «почему горит лампа») — там достаточно точного текста с номером страницы. Пути по меню мультимедиа описывай текстом, скриншоты меню давай только если пользователь просит показать или путь невозможно понять без картинки.',
      'Показ картинки в чате Kimi Work: клиент рендерит inline Markdown-изображения ТОЛЬКО по АБСОЛЮТНОМУ пути к файлу ВНУТРИ рабочей папки текущего чата (относительные пути и файлы вне workspace не отображаются). Поэтому в Kimi Work всегда сохраняй картинки сразу туда: в search_manual_images передавай output_dir="<абсолютная рабочая папка чата>/manual-images", а в get_manual_image — output_path="<абсолютная рабочая папка чата>/manual-crops/<имя>.jpg". Не используй image_path исходной страницы или путь в data/rendered вне workspace для вставки в ответ Kimi Work и не копируй файлы через Bash.',
      'По схемам: соответствие номера и названия бери из поля legend (оно уже отсортировано по номеру, т.к. в сыром тексте колонки переплетаются), если его нет — из текста read_pages. Порядок и направление действий сверяй по процедурному тексту соседних страниц (read_pages) и картинке. Положение на изображении определяй визуально, не выдумывай линии-указатели. Направления давай относительно автомобиля («в сторону спинки», «со стороны водительской двери»), а не «правая сторона рисунка». Кроп делай только через get_manual_image, не через Bash/Python.',
      'Опирайся только на найденный контекст, указывай печатную страницу (printed_page/citation), не путай её с pdf_page. Если модель не получает image-блоки (не-vision клиент), читай image_path/output_image_path своим инструментом просмотра изображений перед описанием расположения.',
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
    description: 'Поиск схем и иллюстраций по тексту, фотографии пользователя (image_path или image_base64) или их комбинации. Возвращает картинки модели как MCP image blocks, image_path (файл страницы на диске для показа пользователю), legend (соответствие номеров и названий) и текст страницы. Для визуальных вопросов (где найти / как сделать физически / как выглядит) показывай схему сразу в первом ответе.',
    inputSchema: z.object({
      query: z.string().max(500).default('').describe('Запрос текстом, например «бачок стеклоомывателя моторный отсек»'),
      query_en: z.string().max(500).optional().describe('Английский перевод запроса для CLIP text-to-image поиска; желательно указывать'),
      image_path: z.string().min(1).max(2048).optional().describe('Локальный путь к фотографии пользователя для поиска похожих страниц'),
      image_base64: z.string().max(20_000_000).optional().describe('Фотография в base64 или data URI, если локальный путь недоступен'),
      limit: z.number().int().min(1).max(5).default(3).describe('Сколько страниц-кандидатов вернуть (до 5). При поиске новой страницы оставляй 2–3, чтобы выбрать подходящую глазами и по legend; пользователю показывай 1 лучшую'),
      include_images: z.boolean().default(true).describe('Прикрепить ли найденные страницы как image-блоки MCP для просмотра моделью'),
      output_dir: z.string().min(1).max(2048).optional().describe('Папка для сохранения JPG-кандидатов. В Kimi Work передай АБСОЛЮТНЫЙ путь рабочей папки текущего чата (например <workspace>/manual-images) — клиент показывает inline-картинки только из рабочей папки чата'),
      page_from: z.number().int().min(1).optional().describe('Нижний предел печатного номера страницы'),
      page_to: z.number().int().min(1).optional().describe('Верхний предел печатного номера страницы'),
      section: z.string().min(1).max(160).optional().describe('Фильтр по подстроке названия раздела'),
    }).strict(),
  }, async (args) => {
    try {
      const payload = await retriever.searchImages(args);
      const content = [];
      const results = [];
      const outputDir = args.output_dir ? path.resolve(args.output_dir) : null;
      for (const item of payload.results) {
        if (args.include_images || outputDir) {
          const pagePart = item.printed_page ?? item.pdf_page;
          const outputPath = outputDir
            ? path.join(outputDir, `manual-p${pagePart}-i${item.image_id}.jpg`)
            : undefined;
          const rendered = await retriever.renderImage(item.image_id, { max_width: 1600, output_path: outputPath });
          results.push({ ...item, output_image_path: rendered.output_image_path });
          if (args.include_images) {
            content.push({ type: 'image', data: rendered.data_base64, mimeType: rendered.mime_type });
          }
        } else {
          results.push(item);
        }
      }
      const enrichedPayload = { ...payload, results };
      content.unshift({ type: 'text', text: JSON.stringify(enrichedPayload, null, 2) });
      return { content, structuredContent: enrichedPayload };
    } catch (error) {
      return asError(error);
    }
  });

  server.registerTool('get_manual_image', {
    description: 'Вернуть страницу инструкции целиком или увеличенный кроп (crop в нормализованных координатах 0..1) по image_id или печатному номеру printed_page. Сохраняет готовую картинку на диск и возвращает output_image_path: используй именно этот путь в Markdown ![...](output_image_path), чтобы показать схему/фрагмент пользователю. Не вырезай картинки вручную через Bash/Python.',
    inputSchema: z.object({
      image_id: z.number().int().min(1).optional().describe('image_id из результата search_manual_images'),
      printed_page: z.number().int().min(1).optional().describe('Печатный номер страницы руководства (альтернатива image_id, если image_id неизвестен)'),
      crop: z.object({
        x: z.number().min(0).max(1),
        y: z.number().min(0).max(1),
        width: z.number().min(0.001).max(1),
        height: z.number().min(0.001).max(1),
      }).optional().describe('Нормализованная область: x,y — левый верхний угол, width,height — размер в долях страницы'),
      max_width: z.number().int().min(256).max(2600).default(1800).describe('Максимальная ширина результата в пикселях'),
      output_path: z.string().min(1).max(2048).optional().describe('Необязательный путь сохранения JPG. В Kimi Work указывай путь ВНУТРИ рабочей папки текущего чата (например <workspace>/manual-crops/p15-key.jpg), иначе клиент не покажет картинку из папки базы. По умолчанию сохраняется в <папка базы>/rendered/'),
    }).strict(),
  }, async (args) => {
    try {
      let imageId = args.image_id;
      if (!imageId && args.printed_page !== undefined) {
        imageId = retriever.findImageByPrintedPage(args.printed_page).id;
      }
      if (!imageId) throw new Error('Укажи image_id или printed_page');

      const rendered = await retriever.renderImage(imageId, args);
      const payload = {
        ...rendered.image,
        output_image_path: rendered.output_image_path,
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
