# Car Manual RAG

**Harness-agnostic** локальный RAG по PDF-инструкции. Ядро проекта не зависит от конкретной модели, агента или клиента. Kimi Work plugin — один из способов установки, но **не единственный**.

Вы можете использовать проект:

| Режим | Кому подходит | Как подключается |
|---|---|---|
| **Kimi Work plugin** | Kimi Work desktop | Родной `kimi.plugin.json` + `marketplace.json` (`mcp + skills`) |
| **Claude Code `.mcp.json`** | Claude Code project/local/user scope | Стандартный MCP stdio |
| **Codex `config.toml`** | Codex CLI / desktop / IDE | Стандартный MCP stdio или Streamable HTTP |
| **Другой MCP-клиент** | Cursor, Windsurf, собственный клиент и т. д. | `mcpServers` JSON / MCP stdio |
| **HTTP или CLI** | Harness без локального stdio или вовсе без MCP | Streamable HTTP `127.0.0.1:3210/mcp` либо shell-команда с JSON |

Ограничение `clients: ["desktop"]` в `marketplace.json` относится **только к карточке Kimi-плагина в Kimi marketplace**. Оно не ограничивает ядро, `src/server.js`, CLI или HTTP-сервер.

## Что общего у всех режимов

- Локальная база SQLite (`node:sqlite`, FTS5 включён).
- Гибридный retrieval: локальные эмбеддинги `multilingual-e5-small` + FTS5 BM25 + Reciprocal Rank Fusion.
- Пять MCP tools: `search_manual`, `read_pages`, `get_chunk_context`, `list_manual_sections`, `manual_info`.
- Ответы со ссылками на **печатные страницы** (`printed_page`), с сохранением отдельного `pdf_page`.
- Ни OpenAI API, ни внешний embeddings API для индексации и поиска не нужны. Ответ генерирует LLM вашего harness.

## Общая подготовка проекта

Требования:

- Node.js >= 22.5 с `node:sqlite` (проверено на Node.js 26).
- Python с пакетом `pypdf` — только для построения индекса. Готовый сервер запускается без Python.
- Локальный PDF руководства. PDF не публикуется в Git из-за прав правообладателя.

```bash
git clone https://github.com/Huzzzy/car-manual-rag.git
cd car-manual-rag
npm ci

# Индексация своего PDF в data/manual.db (стандартный путь)
npm run ingest -- --pdf /absolute/path/to/manual.pdf

# Проверка поиска и сервера
npm run search -- "как работает Auto Hold"
npm test
```

По умолчанию:

- PDF: `<project>/documents/x50-plus-manual.pdf` (можно передать свой через `--pdf` или `MANUAL_PDF_PATH`).
- База: `<project>/data/manual.db`.
- Кэш модели: `<project>/.cache/models`.
- Все пути по умолчанию вычисляются от расположения кода, а не от текущей рабочей директории.

## Режим 1: обычный standalone MCP — Claude Code, Codex, любой клиент

Клиент запускает `src/server.js` как обычный stdio MCP-сервер. Плагинная инфраструктура не используется.

### Claude Code

В репозитории уже есть переносимый `.mcp.json` для сценария, когда Claude Code открыт **в корне этого checkout**. Он использует `${CLAUDE_PROJECT_DIR}` и не содержит машинных путей. Claude Code попросит подтвердить project-scoped MCP server.

Если вы хотите добавить сервер в `.mcp.json` **другого** проекта или в пользовательский конфиг:

1. Возьмите `config-examples/mcpServers.json`.
2. Замените `<PROJECT_ROOT>` на **абсолютный** путь к вашему checkout, например `/home/user/car-manual-rag`.
3. Добавьте содержимое в `mcpServers` вашего `.mcp.json` (не перезаписывая существующие серверы) или добавьте сервер штатной командой вашего клиента.
4. Запустите клиент и одобрите MCP server, если клиент спросит.

Блок выглядит так (после замены пути):

```json
{
  "mcpServers": {
    "car-manual-rag": {
      "command": "node",
      "args": ["/absolute/path/to/car-manual-rag/src/server.js"],
      "env": {
        "MANUAL_DB_PATH": "/absolute/path/to/car-manual-rag/data/manual.db"
      }
    }
  }
}
```

### Codex

В `config-examples/codex.config.toml` лежит фрагмент для `~/.codex/config.toml` или trusted-project `.codex/config.toml`. Замените `<PROJECT_ROOT>` на абсолютный путь и объедините фрагмент с существующим конфигом. Используется официальный формат `[mcp_servers.<name>]` с `command`, `args`, `cwd` (или `url` для HTTP).

### Любой другой клиент

- Базовый шаблон `mcpServers`: `config-examples/mcpServers.json`.
- Шаблон VS Code (`servers`): `config-examples/vscode.mcp.json`.
- Если клиент запускается с урезанным `PATH`, замените `"command": "node"` на абсолютный путь к Node (`node -p 'process.execPath'`).

## Режим 2: Kimi Work plugin

В корне лежат:

- `kimi.plugin.json` — манифест `mcp + skills` для плагинного механизма Kimi.
- `marketplace.json` — Kimi marketplace v2 с `clients: ["desktop"]`.
- `skills/car-manual-rag/SKILL.md` — плагинный skill для правильного использования MCP tools.

Установка:

1. Через Plugin Builder по ссылке `https://github.com/Huzzzy/car-manual-rag`.
2. Через custom marketplace URL: `https://raw.githubusercontent.com/Huzzzy/car-manual-rag/main/marketplace.json`.
3. Через UI кастомной установки из GitHub-репозитория.

### Чистая установка плагина из GitHub

В plugin-архиве из публичного Git нет PDF и `node_modules`, поэтому launcher из `scripts/plugin-mcp.mjs` требует однократного setup **в папке установленной копии плагина**:

```bash
node "/absolute/path/to/installed/plugin/scripts/setup.mjs" "/absolute/path/to/manual.pdf"
```

Скрипт делает `npm ci` и строит `data/manual.db`. После этого перезагрузите/перезапустите MCP сервера плагина. Setup никогда не запускается автоматически.

## Альтернативные транспорты: HTTP и CLI

### Streamable HTTP

```bash
# Порт 3210 по умолчанию, слушает только 127.0.0.1
npm run server:http
```

MCP URL: `http://127.0.0.1:3210/mcp`. Этот вариант полезен для клиентов, которые подключаются по URL, работают в контейнере или на другой машине. При выставлении наружу используйте TLS и аутентификацию.

### CLI для harness без MCP

```bash
npm run search -- "какой бензин заливать"
npm run search -- --json "как прикурить"
```

JSON-режим можно вызывать из скриптов и других agent harness напрямую.

## Несколько руководств

Для разных PDF используйте отдельные базы и разные записи MCP с разными именами серверов:

```bash
npm run ingest -- \
  --pdf /absolute/path/to/another-manual.pdf \
  --db /absolute/path/to/another-manual.db
```

Для этой базы задайте `MANUAL_DB_PATH=/absolute/path/to/another-manual.db` в `env` соответствующего MCP-сервера. Индексация пересобирает базу целиком; дописывание нескольких PDF в одну базу в текущей версии не поддерживается.

## Переменные окружения

| Переменная | Назначение | По умолчанию |
|---|---|---|
| `MANUAL_DB_PATH` | Путь к SQLite-индексу | `<project>/data/manual.db` |
| `MANUAL_PDF_PATH` | PDF для `npm run ingest` | `<project>/documents/x50-plus-manual.pdf` |
| `EMBEDDING_MODEL` | Модель embeddings | `Xenova/multilingual-e5-small` |
| `MANUAL_DOCUMENT_TITLE` | Необязательное ручное название документа | PDF `Title` или имя PDF без расширения |
| `MCP_HTTP_HOST` | Интерфейс HTTP-сервера | `127.0.0.1` |
| `MCP_HTTP_PORT` | Порт HTTP-сервера | `3210` |

## Точность и ограничения

- Для сканированного PDF без текстового слоя сначала нужен OCR.
- `printed_page` — печатный номер руководства, `pdf_page` — номер страницы внутри PDF; они могут отличаться.
- Извлечение сложных таблиц не всегда идеально: сомнительные значения проверяйте через `read_pages` или визуально в PDF.
- Kimi plugin skill дополнительно требует сообщать о вариантах `Тип I` / `Тип II` и не отвечать по догадкам. В standalone режиме сервер передаёт аналогичные инструкции через MCP `instructions`, а итоговый стиль ответа задаёт ваш harness.
