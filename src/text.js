const NUMBER_ONLY = /^\d{1,3}$/;

function cleanText(text) {
  return text
    .replace(/\u00ad/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function analyzePage(rawText, previousPrintedPage = null, previousSection = 'Общие сведения') {
  const lines = (rawText || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (!lines.length) {
    return {
      printed_page: previousPrintedPage === null ? null : previousPrintedPage + 1,
      section: previousSection,
      text: '',
    };
  }

  const isPageNumber = (line) => NUMBER_ONLY.test(line);
  let printedPage = null;
  let section = previousSection;
  let bodyLines = lines;

  // Running headers in this manual are normally "section title", then page number.
  if (!isPageNumber(lines[0]) && lines[1] && isPageNumber(lines[1])) {
    printedPage = Number(lines[1]);
    section = lines[0].slice(0, 160);
    bodyLines = lines.slice(2);
  } else if (isPageNumber(lines[0])) {
    printedPage = Number(lines[0]);
    bodyLines = lines.slice(1);
  }

  // For pages without a regular running header, use a standalone page number near an edge.
  if (printedPage === null) {
    const candidates = [
      ...lines.slice(0, 4).map((line, index) => ({ line, index })),
      ...lines.slice(-4).map((line, index) => ({ line, index: lines.length - 4 + index })),
    ]
      .filter(({ line }) => isPageNumber(line))
      .map(({ line }) => Number(line));

    if (previousPrintedPage !== null) {
      const expected = previousPrintedPage + 1;
      if (candidates.includes(expected)) printedPage = expected;
    } else if (candidates.length) {
      printedPage = candidates[0];
    }

    // Remove a candidate only if it was in the header/footer position.
    if (printedPage !== null) {
      const candidateIndex = bodyLines.findIndex((line, index) => (
        index < 4 || index >= bodyLines.length - 4
      ) && Number(line) === printedPage && isPageNumber(line));
      if (candidateIndex >= 0) bodyLines = bodyLines.filter((_, index) => index !== candidateIndex);
    }
  }

  // Once numbered pages begin, interpolate missing printed numbers instead of mixing PDF indexes.
  if (printedPage === null && previousPrintedPage !== null) {
    printedPage = previousPrintedPage + 1;
  }

  return {
    printed_page: printedPage,
    section,
    text: cleanText(bodyLines.join('\n')),
  };
}

function preferredCut(text, start, maxEnd) {
  const minEnd = start + Math.floor((maxEnd - start) * 0.55);
  const slice = text.slice(start, maxEnd);

  for (const pattern of [/\. (?=[А-ЯЁA-Z•])/g, /[;:] (?=[А-ЯЁA-Z•])/g, / • /g, / /g]) {
    let last = -1;
    let match;
    const re = new RegExp(pattern.source, pattern.flags);
    while ((match = re.exec(slice)) !== null) {
      const absolute = start + match.index + (pattern.source === ' ' ? 1 : match[0].length);
      if (absolute >= minEnd) last = absolute;
    }
    if (last !== -1) return last;
  }
  return maxEnd;
}

export function chunkText(text, maxChars = 1200, overlap = 180) {
  const clean = cleanText(text);
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const chunks = [];
  let start = 0;

  while (start < clean.length) {
    let end = Math.min(start + maxChars, clean.length);
    if (clean.length - end < 280) {
      end = clean.length;
    } else {
      end = preferredCut(clean, start, end);
    }

    const piece = clean.slice(start, end).trim();
    if (piece.length >= 80 || !chunks.length) chunks.push(piece);
    if (end >= clean.length) break;

    let next = Math.max(start + 1, end - overlap);
    // Do not start in the middle of a word when there is whitespace nearby.
    const space = clean.indexOf(' ', next);
    if (space !== -1 && space < next + 80) next = space + 1;
    start = next;
  }

  return chunks;
}

export function resolveDocumentTitle({ pdfTitle, filePath, envTitle } = {}) {
  const override = (envTitle || '').trim();
  if (override) return override;
  const metadata = (pdfTitle || '').trim();
  if (metadata) return metadata;
  const name = String(filePath || 'Документ без названия').split(/[\\/]/).pop();
  return name.replace(/\.pdf$/i, '') || 'Документ без названия';
}

export function parseTocEntries(rawToc) {
  const start = rawToc.indexOf('Содержание');
  if (start === -1) return [];

  const lines = rawToc.slice(start + 'Содержание'.length).split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const entries = [];
  let current = null;
  let lastPage = 0;

  for (const line of lines) {
    const match = line.match(/^(\d{1,3})\s+(.+)$/);
    if (match) {
      const page = Number(match[1]);
      // Ignore OCR/layout duplicates that jump backwards in the TOC.
      if (page < lastPage) {
        current = null;
        continue;
      }
      current = { page, title: match[2].trim() };
      entries.push(current);
      lastPage = page;
    } else if (current) {
      current.title = `${current.title} ${line}`.replace(/\s+/g, ' ').trim();
    }
  }

  return entries;
}

const STOP_WORDS = new Set([
  'как', 'что', 'где', 'когда', 'почему', 'зачем', 'сколько', 'какой', 'какая', 'какие',
  'для', 'или', 'при', 'под', 'над', 'без', 'через', 'между', 'про', 'обо', 'его', 'её',
  'она', 'оно', 'они', 'это', 'этот', 'эта', 'этого', 'можно', 'нужно', 'надо', 'есть',
  'быть', 'был', 'была', 'были', 'будет', 'делать', 'сделать', 'если', 'то', 'же', 'ли',
  'не', 'на', 'в', 'во', 'с', 'со', 'по', 'из', 'к', 'у', 'о', 'об', 'и', 'а', 'но',
]);

const IMPERATIVE_WORDS = new Set([
  'нажмите', 'нажать', 'нажимайте', 'сдвиньте', 'сдвинуть', 'переместите', 'поднимите', 'поднимайте',
  'опустите', 'опускайте', 'потяните', 'откиньтесь', 'возьмитесь', 'установите', 'откройте', 'закройте',
  'вставьте', 'извлеките', 'поверните', 'поворачивайте', 'надавите', 'отпустите', 'отпускайте',
  'убедитесь', 'проверьте', 'затяните', 'отверните', 'снимите', 'слейте', 'залейте', 'включите',
  'выключите', 'начните', 'отсоедините', 'подсоедините', 'сложите', 'разложите', 'удерживайте',
  'удержите', 'вращайте', 'прижмите', 'вытяните', 'введите', 'дождитесь', 'подождите',
  'прикрепите', 'прикрепить', 'обновляйте', 'обновите', 'подключите', 'подключить', 'выберите',
  'посетите', 'настройте', 'закрепите', 'присоедините', 'воспользуйтесь', 'загрузите', 'загрузить',
  'включить', 'выключить', 'повернуть', 'открыть', 'закрыть', 'снять',
  // Non-Russian manuals: procedure steps start with these verbs too.
  'attach', 'connect', 'press', 'open', 'close', 'turn', 'plug', 'select', 'install', 'remove',
  'download', 'ensure', 'visit', 'push', 'pull', 'rotate', 'fixez', 'connectez', 'appuyez',
  'befestigen', 'verbinden', 'befestige', 'drücken', 'fije', 'conecte',
]);
const IMPERATIVE_PHRASE_PREFIXES = [
  'one click', 'short press', 'long press', 'for more', 'pour plus', 'для получения',
];
const NON_LABEL_START_WORDS = new Set([
  'когда', 'если', 'чтобы', 'для', 'после', 'перед', 'при', 'не', 'во', 'из', 'от',
]);

/**
 * Extract numbered callout labels ("1. Label; 2. Label") into a number-keyed map.
 * Multi-column PDF text often interleaves labels (1, 5, 2, 6...), so markers are matched
 * anywhere and the result object is ordered by numeric key. Procedural steps starting
 * with imperative verbs are excluded so they do not masquerade as part names.
 */
export function parseNumberedLegend(text) {
  const clean = cleanText(text || '');
  if (!clean) return {};

  // Allow "2.Подключите" (no space after dot) while ignoring decimals like "2.0".
  const markerRe = /(?:^|\s)(\d{1,2})\.\s*(?=[\p{L}])/gu;
  const markers = [];
  let match;
  while ((match = markerRe.exec(clean)) !== null) {
    markers.push({ n: Number(match[1]), contentStart: match.index + match[0].length, matchIndex: match.index });
  }

  const entries = new Map();
  for (let i = 0; i < markers.length; i += 1) {
    const current = markers[i];
    const end = i + 1 < markers.length ? markers[i + 1].matchIndex : clean.length;
    let label = clean.slice(current.contentStart, end).trim();
    const periodSpace = label.indexOf('. ');
    if (periodSpace !== -1) label = label.slice(0, periodSpace);
    const jpPeriod = label.indexOf('。');
    if (jpPeriod !== -1) label = label.slice(0, jpPeriod);
    label = label.replace(/[;.。\s]+$/, '').trim();

    if (current.n < 1 || current.n > 40 || label.length < 3 || label.length > 140) continue;
    const lowerLabel = label.toLocaleLowerCase('ru-RU');
    const words = lowerLabel.split(/[^\p{L}]+/u).filter(Boolean);
    const firstWord = words[0] || '';
    if (IMPERATIVE_WORDS.has(firstWord) || NON_LABEL_START_WORDS.has(firstWord)) continue;
    // Japanese sentence steps contain kana; callout labels parser is tuned for Latin/Cyrillic scripts.
    if (/[\u3040-\u30ff]/.test(label)) continue;
    if (IMPERATIVE_PHRASE_PREFIXES.some((prefix) => lowerLabel.startsWith(prefix))) continue;
    if (/чтобы(?=\s|[,;:]|$)/iu.test(label) || /в противном случае/iu.test(label)) continue;
    if (!entries.has(current.n)) entries.set(current.n, label);
  }

  if (entries.size < 3) return {};
  // Callout legends are numbered 1..N densely; surviving sparse subsets like {1,5} or {1,3,5}
  // are procedure steps whose middle items were filtered out by length or phrasing.
  const keys = [...entries.keys()].sort((a, b) => a - b);
  for (let i = 0; i < keys.length; i += 1) {
    if (keys[i] !== i + 1) return {};
  }
  return Object.fromEntries(keys.map((k) => [k, entries.get(k)]));
}

export function buildFtsQuery(query) {
  const tokens = (query.toLocaleLowerCase('ru-RU').match(/[\p{L}\p{N}]+/gu) || [])
    .filter((token) => token.length >= 2 && !STOP_WORDS.has(token))
    .slice(0, 16);

  const unique = [...new Set(tokens)];
  return unique.map((token) => `"${token.replace(/"/g, '""')}"*`).join(' OR ');
}
