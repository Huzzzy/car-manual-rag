# Car Manual RAG для Kimi Work

Локальный RAG по PDF-руководству и **Kimi Work plugin** (`mcp + skills`). Плагин поднимает собственный stdio MCP-сервер и учит Kimi Work отвечать по проверенному тексту инструкции с номерами печатных страниц.

**Поддерживаемый плагинный хост — только Kimi Work desktop.** Это ограничено и в `marketplace.json` (`clients: ["desktop"]`).

## Что внутри

- `kimi.plugin.json` — родной манифест Kimi в корне репозитория.
- `marketplace.json` — Kimi marketplace format v2 для установки по URL каталога.
- `skills/car-manual-rag/SKILL.md` — правила поиска, уточнения контекста и цитирования страниц.
- `src/` — гибридный retrieval и MCP-сервер.
- `scripts/plugin-mcp.mjs` — stdio launcher внутри установленной копии плагина.
- `scripts/setup.mjs` — явная однократная установка зависимостей и построение индекса. **Автоматически не запускается.**

MCP-сервер выполняет retrieval. Ответ генерирует модель Kimi Work. Внешний API эмбеддингов не используется: `multilingual-e5-small` работает локально.

## Поиск

Гибридный поиск объединяет:

- локальные эмбеддинги `multilingual-e5-small` (cosine similarity);
- SQLite FTS5 BM25 для точных терминов, названий и значений;
- Reciprocal Rank Fusion для объединения списков кандидатов.

MCP tools: `search_manual`, `read_pages`, `get_chunk_context`, `list_manual_sections`, `manual_info`.

## Установка из GitHub / marketplace

В репозитории `marketplace.json` содержит `source: https://github.com/Huzzzy/car-manual-rag` и ограничение `clients: ["desktop"]`.

Варианты установки:

1. Дать Kimi Plugin Builder ссылку на репозиторий и попросить импортировать его как Kimi plugin.
2. Подключить в Kimi Work этот URL как custom marketplace:

   `https://raw.githubusercontent.com/Huzzzy/car-manual-rag/main/marketplace.json`

3. Установить непосредственно из GitHub-репозитория через поддерживаемый UI кастомной установки.

### Однократная подготовка чистой установки

В публичный Git сейчас не входят исходный PDF (он принадлежит правообладателю), `node_modules` и готовая база индекса. Поэтому установка из чистого GitHub checkout требует однократной подготовки **в папке установленной копии плагина**:

```bash
node "/absolute/path/to/installed/plugin/scripts/setup.mjs" "/absolute/path/to/manual.pdf"
```

Скрипт выполняет `npm ci` и собирает `data/manual.db`. После его завершения перезагрузите/перезапустите MCP сервера плагина в Kimi Work. Путь к установленной копии можно посмотреть в карточке плагина или найти по имени `kimi.plugin.json` в каталоге `plugins/managed` текущего Kimi runtime.

По умолчанию launcher ищет базу в таком порядке:

1. `CAR_MANUAL_RAG_DB_PATH` или `MANUAL_DB_PATH` из окружения.
2. `<plugin root>/data/manual.db` (сюда собирает `setup.mjs`).
3. `~/.local/share/car-manual-rag/manual.db` (или под `XDG_DATA_HOME`).

Первая индексация или первый поиск скачивает локальную модель в кэш. Для построения индекса нужен Python с пакетом `pypdf`; сканированный PDF без текстового слоя требует предварительного OCR.

## Разработка и проверка

```bash
npm ci
npm run ingest -- --pdf /absolute/path/to/manual.pdf
npm test
npm run test:smoke
```

Используется Node.js >= 22.5 с `node:sqlite` (проверено на Node.js 26).

Название документа не зашито: оно берётся из `MANUAL_DOCUMENT_TITLE`, затем из PDF `Title`, иначе из имени PDF-файла.

## Безопасность и данные

- PDF и производный индекс не публикуются в GitHub.
- Поиск и embeddings локальные; плагин не отправляет текст руководства во внешний сервис embeddings.
- Ответы модели передаются в контекст вашей модели Kimi Work так же, как результаты других локальных инструментов.
- В ответах skill использует `printed_page` (`стр. N`), а не индекс страницы PDF.
- Если инструкция различает исполнения `Тип I` / `Тип II` или опциональное оборудование, skill обязан это упомянуть, а не молча выбрать вариант.
