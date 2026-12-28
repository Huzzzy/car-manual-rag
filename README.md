# Car Manual RAG

Локальный гибридный RAG по PDF-инструкции и harness-agnostic MCP-сервер на Node.js. Нет зависимости от конкретного агента, LLM или клиента: retrieval работает локально, а найденный контекст можно использовать с Kimi, Claude, GPT, локальной моделью или обычным скриптом.

## Возможности

- **MCP stdio** — клиент запускает `src/server.js` и закрывает его после сессии.
- **MCP Streamable HTTP** — сервер доступен по URL, endpoint по умолчанию `http://127.0.0.1:3210/mcp`.
- **CLI** — поиск для скриптов и агентов без MCP, в том числе с JSON-выводом.
- **Гибридный retrieval** — локальные эмбеддинги `multilingual-e5-small` + SQLite FTS5 BM25, объединённые Reciprocal Rank Fusion.
- **Ответы со ссылками на страницы** — хранятся и печатный номер страницы, и номер страницы внутри PDF.

Один набор пяти tools доступен через все MCP-транспорты:

| Tool | Назначение |
|---|---|
| `search_manual` | Гибридный поиск, опциональные фильтры `page_from`, `page_to`, `section` |
| `read_pages` | Чтение до 8 страниц целиком |
| `get_chunk_context` | Соседние чанки на той же странице |
| `list_manual_sections` | Разделы и диапазоны страниц |
| `manual_info` | Метаданные индекса и название документа |

MCP-сервер выполняет retrieval, а ответ генерирует модель в вашем harness. Внешний LLM API для индексации или поиска не используется.

## Быстрый старт

Требования:

- Node.js >= 22.5 с `node:sqlite` (проверено на Node.js 26).
- Python с пакетом `pypdf` — только для индексации PDF. Для запуска готового индекса Python не нужен.

```bash
git clone git@github.com:Huzzzy/car-manual-rag.git
cd car-manual-rag
npm ci

# Создайте индекс по своему PDF. PDF не входит в Git.
npm run ingest -- \
  --pdf /absolute/path/to/manual.pdf \
  --db "$PWD/data/manual.db"

npm run search -- "какое масло лить"
npm test
npm run test:smoke
```

По умолчанию путь к PDF — `documents/x50-plus-manual.pdf`, путь к индексу — `data/manual.db`. PDF, `data/`, `node_modules` и кэш модели исключены из Git. При первой индексации или первом поиске модель автоматически скачивается в `.cache/models`.

## Команды

```bash
npm run ingest                         # пересобрать индекс по умолчанию
npm run search -- "какое масло лить"   # человекочитаемый вывод
npm run search -- --json "как прикурить"
npm run server                         # MCP stdio
npm run server:http                    # MCP Streamable HTTP
npm test                               # unit-тесты
npm run test:smoke                     # retrieval + реальные stdio и HTTP MCP клиенты
```

Переменные окружения:

| Переменная | Назначение | По умолчанию |
|---|---|---|
| `MANUAL_DB_PATH` | Путь к SQLite-индексу | `<project>/data/manual.db` |
| `MANUAL_PDF_PATH` | PDF для `npm run ingest` | `<project>/documents/x50-plus-manual.pdf` |
| `EMBEDDING_MODEL` | Модель embeddings | `Xenova/multilingual-e5-small` |
| `MANUAL_DOCUMENT_TITLE` | Необязательное ручное название документа | PDF `Title` или имя PDF без расширения |
| `MCP_HTTP_HOST` | Интерфейс HTTP-сервера | `127.0.0.1` |
| `MCP_HTTP_PORT` | Порт HTTP-сервера | `3210` |

Сервер можно запускать из любой рабочей директории: пути по умолчанию вычисляются от расположения кода. Все параметры подключения можно переопределить через env.

## Несколько инструкций

Используйте отдельную базу для каждого руководства:

```bash
npm run ingest -- \
  --pdf /absolute/path/to/another-manual.pdf \
  --db /absolute/path/to/another-manual.db

MANUAL_DB_PATH=/absolute/path/to/another-manual.db npm run server
```

В MCP-конфиге клиента укажите тот же `MANUAL_DB_PATH` в `env` сервера и задайте серверу отдельное имя. Индексация пересобирает базу целиком; несколько PDF в одну существующую базу пока не дописываются.

## Название документа

Название не зашито в код. При индексации приоритет такой:

1. `MANUAL_DOCUMENT_TITLE`.
2. Метаданные PDF `Title`.
3. Имя PDF без `.pdf`.

`MANUAL_DOCUMENT_TITLE` также работает при запуске сервера и переопределяет название без пересборки базы.

## Подключение к MCP-клиенту

В репозитории лежат шаблоны, которые нужно объединить с существующими настройками клиента, а не копировать поверх них:

- `mcp-config.json` — распространённый формат с `mcpServers`.
- `mcp-config.http.json` — HTTP URL-вариант того же формата.
- `mcp-config.vscode.json` — формат VS Code с `servers`.
- `mcp-config.codex.toml` — TOML-фрагмент для формата `[mcp_servers.*]`.

Замените `<PROJECT_ROOT>` на абсолютный путь к локальной копии репозитория. В stdio-примерах используется нейтральный `"command": "node"`. Если GUI-клиент не видит `node` из-за своего `PATH`, укажите абсолютный путь из `node -p 'process.execPath'`.

Для HTTP-конфигурации сервер нужно запустить заранее:

```bash
npm run server:http
```

По умолчанию он слушает только `127.0.0.1`. При выставлении в сеть через `0.0.0.0` используйте reverse proxy с TLS и аутентификацией.

## Как устроен индекс и retrieval

- Извлечение текста: `pypdf`, страница за страницей. Для сканированного PDF без текстового слоя сначала требуется OCR.
- Чанки: до 1200 символов, перекрытие 180, страницы не склеиваются.
- Хранение: встроенный в Node.js `node:sqlite`, таблицы `pages`, `chunks`, `meta` и виртуальная таблица FTS5.
- Эмбеддинги: `Xenova/multilingual-e5-small` quantized, 384 измерения.
- Объединение кандидатов: Reciprocal Rank Fusion.

В ответах ориентируйтесь на `citation` / `printed_page` — печатный номер страницы руководства. `pdf_page` — номер страницы внутри PDF и может отличаться. Редкую табличную вёрстку при сомнениях проверяйте через `read_pages` или визуально в исходном PDF.
