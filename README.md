# Car Manual RAG

**Harness-agnostic мультимодальный RAG** по PDF-инструкции: индексирует и текст, и отрендеренные страницы со схемами и фотографиями. Модель получает сами изображения через MCP, а не только их описания.

Ядро проекта не зависит от конкретного клиента. Доступны два независимых способа установки:

- **Standalone MCP / HTTP / CLI** — для Claude Code, Codex, других MCP-клиентов и скриптов.
- **Kimi Work plugin** (`mcp + skills`) — готовая плагинная упаковка для Kimi Work desktop. Ограничение `clients: ["desktop"]` в `marketplace.json` относится только к этой плагинной карточке, а не к ядру проекта.

## Возможности

### Текстовый retrieval

- чанки с перекрытием и привязкой к печатной и PDF-страницам;
- локальные `multilingual-e5-small` эмбеддинги + SQLite FTS5 BM25;
- Reciprocal Rank Fusion и чтение страниц целиком для проверки таблиц и процедур.

### Визуальный retrieval

- все страницы рендерятся через `pypdfium2` в JPEG (поэтому учитываются и векторные схемы, и растровые фотографии, и надписи на рисунке);
- каждая страница имеет CLIP-вектор изображения и multilingual-e5 вектор текста/легенды;
- поиск работает по тексту, по фотографии пользователя (`image_path` или `image_base64`) и по комбинации «фото + вопрос»;
- при наличии фотографии ведущим сигналом остаётся image-to-image сходство — общее слово вроде «стеклоомыватель» не уводит результат на страницы про дворники;
- MCP-сервер возвращает найденные изображения как стандартные `image` content blocks и одновременно отдаёт `image_path` и текст легенды;
- есть инструмент увеличения фрагмента для проверки тонких линий-указателей.

## Инструменты MCP

Во всех режимах доступны **7 tools**:

| Tool | Назначение |
|---|---|
| `search_manual` | Гибридный поиск по тексту с фильтрами страниц и раздела |
| `search_manual_images` | Поиск по изображениям и тексту легенд; возвращает сами картинки модели |
| `get_manual_image` | Страница целиком или увеличенный `crop` в нормализованных координатах 0..1 |
| `read_pages` | Текст до 8 страниц целиком |
| `get_chunk_context` | Соседние текстовые чанки на той же странице |
| `list_manual_sections` | Разделы и диапазоны страниц |
| `manual_info` | Сведения о текстовом и графическом индексе |

Модель — не обязательно vision-модель для текстовых вопросов, но **для разбора самой схемы нужна модель с поддержкой изображений**. В standalone MCP сервер предоставляет как `image` blocks, так и `image_path`; клиент, который не передаёт image blocks модели, может открыть локальный файл своим инструментом просмотра изображений.

## Как работает визуальный поиск

`search_manual_images` принимает:

- `query` — вопрос/запрос на русском;
- `query_en` — желательный английский вариант для CLIP text-to-image (`engine compartment washer fluid reservoir`);
- `image_path` — локальный путь к фотографии пользователя;
- `image_base64` — фотография в base64 или data URI, если путь недоступен;
- `limit` (1–5), `include_images`, фильтры `page_from`, `page_to`, `section`.

Передавать `image_path` **и** `image_base64` одновременно нельзя. Можно передать только фотографию или фотографию вместе с текстовым вопросом.

`get_manual_image` принимает `image_id` и опциональный `crop`:

```json
{
  "image_id": 15,
  "crop": { "x": 0.08, "y": 0.14, "width": 0.4, "height": 0.52 },
  "max_width": 1800
}
```

`x` и `y` — левый верхний угол в долях ширины и высоты страницы, `width` и `height` — размеры области в долях. Должно выполняться `x + width <= 1` и `y + height <= 1`.

### Правило качества ответа по схеме

Легенда на странице надёжно отвечает за соответствие «номер → название детали». Положение детали и линию-указателя модель должна определять по изображению, а не по одному тексту. Если линию нельзя уверенно проследить даже после `get_manual_image`, правильный ответ — честно сказать об этом, показать схему и номер позиции из легенды, а не придумывать трассировку.

## Standalone: установка из GitHub

Требования:

- Node.js >= 22.5 с `node:sqlite` (проверено на Node.js 26).
- Python с пакетами из `requirements.txt`: `pypdf`, `pypdfium2`, `Pillow`.

```bash
git clone https://github.com/Huzzzy/car-manual-rag.git
cd car-manual-rag
npm ci
python3 -m pip install -r requirements.txt

npm run ingest -- --pdf /absolute/path/to/manual.pdf
npm test
npm run test:smoke
```

По умолчанию база создаётся в `data/manual.db`, отрендеренные страницы — в `data/page-images/`. Пути в SQLite относительные: при переносе базы вместе с `page-images/` ссылки на картинки остаются рабочими.

Для локального изолированного Python окружения можно использовать `.venv` — `npm run ingest` автоматически использует `.venv/bin/python` (или `.venv/Scripts/python.exe`), если оно создано.

## Standalone MCP подключение

Плагинная инфраструктура для этих вариантов не нужна. Запускается обычный `src/server.js`.

### Claude Code `.mcp.json`

В корне репозитория есть `.mcp.json` с `${CLAUDE_PROJECT_DIR}` для Claude Code, открытого в корне checkout.

Чтобы добавить сервер в `.mcp.json` **другого** проекта или в пользовательский конфиг:

1. Скопируй блок из `config-examples/mcpServers.json`.
2. Замени `<PROJECT_ROOT>` на абсолютный путь к checkout.
3. Добавь сервер в `mcpServers` существующего JSON-файла, не удаляя другие серверы.
4. При необходимости замени `command: "node"` на абсолютный путь к Node.

### Codex

`config-examples/codex.config.toml` — готовый фрагмент `[mcp_servers.car_manual_rag]` с `command`, `args`, `cwd` для stdio и закомментированный вариант `url` для Streamable HTTP. Добавь его в `~/.codex/config.toml` или trusted-project `.codex/config.toml`, заменив `<PROJECT_ROOT>`.

### Другие клиенты

- `config-examples/mcpServers.json` — обычный формат `mcpServers`.
- `config-examples/vscode.mcp.json` — формат VS Code `servers`.

## Streamable HTTP и CLI

HTTP MCP для клиентов по URL или из другой машины/контейнера:

```bash
npm run server:http
# http://127.0.0.1:3210/mcp
```

По умолчанию слушается только `127.0.0.1`. При публикации наружу используй reverse proxy с TLS и аутентификацией. Новые инструменты `search_manual_images` и `get_manual_image` также работают через этот HTTP transport.

CLI для проверки текстового поиска и harness без MCP:

```bash
npm run search -- "как работает Auto Hold"
npm run search -- --json "какой бензин и объём бака"
```

## Kimi Work plugin

В репозитории есть `kimi.plugin.json`, `marketplace.json` v2 и `skills/car-manual-rag/SKILL.md`. Плагин добавляет к MCP правила зрительного разбора: легенда отдельно от линии, явное указание перспективы, увеличение через `crop`, честный отказ при нечитаемой линии.

Установка из GitHub:

- `https://github.com/Huzzzy/car-manual-rag`
- custom marketplace URL: `https://raw.githubusercontent.com/Huzzzy/car-manual-rag/main/marketplace.json`

В чистом plugin checkout нет PDF, `node_modules` и локальной базы, поэтому требуется однократная подготовка в папке установленного плагина:

```bash
node "/absolute/path/to/installed/plugin/scripts/setup.mjs" "/absolute/path/to/manual.pdf"
```

`setup.mjs` выполняет `npm ci`, создаёт локальное `.venv` с Python-зависимостями из `requirements.txt` и строит текстовый + графический индекс. Автоматически он не запускается. После setup перезагрузите/перезапустите MCP сервера плагина.

## Несколько руководств и переменные окружения

Для каждого PDF используй отдельную базу и отдельное имя MCP-сервера:

```bash
npm run ingest -- \
  --pdf /absolute/path/to/another-manual.pdf \
  --db /absolute/path/to/another-manual.db
```

Каталог `page-images/` будет создан рядом с этой конкретной базой. В конфиге сервера укажи `MANUAL_DB_PATH` на неё. Индексация пересобирает базу целиком.

| Переменная | Назначение |
|---|---|
| `MANUAL_DB_PATH` | Путь к SQLite-индексу (по умолчанию `<project>/data/manual.db`) |
| `MANUAL_PDF_PATH` | PDF для индексации по умолчанию |
| `PYTHON` | Путь к Python с установленным `requirements.txt` |
| `EMBEDDING_MODEL` | Текстовая модель (по умолчанию `Xenova/multilingual-e5-small`) |
| `VISION_MODEL` | CLIP-модель (по умолчанию `Xenova/clip-vit-base-patch32`) |
| `MANUAL_DOCUMENT_TITLE` | Необязательное ручное название документа |
| `MCP_HTTP_HOST`, `MCP_HTTP_PORT` | Настройки HTTP-сервера |

## Данные, лицензия и ограничения

- PDF, база, рендеры страниц, модели и виртуальное Python-окружение исключены из Git.
- Текст и изображения обрабатываются локально; embeddings/CLIP тоже локальные. Найденный контекст передаётся твоей модели как результаты инструментов твоего harness.
- Сканированный PDF без текстового слоя требует OCR, но страницы всё равно можно отрендерить и искать визуально. В текущей версии для них сильнее будут CLIP и визуальная модель, чем легенда из текста.
- `printed_page` — печатный номер руководства, `pdf_page` — номер страницы PDF. В ответах используй печатный.
