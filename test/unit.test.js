import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzePage, buildFtsQuery, chunkText, parseNumberedLegend, parseTocEntries, resolveDocumentTitle } from '../src/text.js';
import { pageImagesDirName } from '../src/config.js';

test('detects running header, section and printed page', () => {
  const page = analyzePage(
    'Функции доступа и управления замками автомобиля\n15\nКлюч и противоугонная\nсистема\nТекст раздела.',
    14,
    'Старое название',
  );
  assert.equal(page.printed_page, 15);
  assert.equal(page.section, 'Функции доступа и управления замками автомобиля');
  assert.equal(page.text.includes('15'), false);
  assert.match(page.text, /Текст раздела\./);
});

test('interpolates printed page when running number is absent', () => {
  const page = analyzePage('Текст продолжающейся страницы.', 19, 'Ключ');
  assert.equal(page.printed_page, 20);
  assert.equal(page.section, 'Ключ');
});

test('chunks long text with overlap and bounded size', () => {
  const sentence = 'Проверяйте давление в шинах перед поездкой и при холодной шине. ';
  const text = sentence.repeat(100);
  const chunks = chunkText(text, 600, 100);
  assert.ok(chunks.length > 2);
  assert.ok(chunks.every((chunk) => chunk.length <= 650));
  assert.ok(chunks.every((chunk) => chunk.length > 80));
});

test('resolves document title from override, PDF metadata or filename', () => {
  assert.equal(resolveDocumentTitle({ filePath: '/tmp/vw-golf.pdf', pdfTitle: 'Manual Title' }), 'Manual Title');
  assert.equal(resolveDocumentTitle({ filePath: '/tmp/vw-golf.pdf', pdfTitle: '  ' }), 'vw-golf');
  assert.equal(
    resolveDocumentTitle({ filePath: '/tmp/vw-golf.pdf', pdfTitle: 'Manual Title', envTitle: 'Golf 8' }),
    'Golf 8',
  );
});

test('parses wrapped TOC headings and ignores backwards layout duplicates', () => {
  const toc = `Содержание\n9 О настоящем руководстве\n15 Ключ и противоугонная\nсистема\n24 Пусковой переключатель\n13 Оборудование салона\n27 Сиденья`;
  assert.deepEqual(parseTocEntries(toc), [
    { page: 9, title: 'О настоящем руководстве' },
    { page: 15, title: 'Ключ и противоугонная система' },
    { page: 24, title: 'Пусковой переключатель' },
    { page: 27, title: 'Сиденья' },
  ]);
});

test('parses interleaved two-column legend and sorts keys numerically', () => {
  const text = 'Моторный отсек 1. Расширительный бачок системы охлаждения двигателя 5. Блок предохранителей в моторном отсеке 2. Крышка маслозаливной горловины 6. Корпус воздушного фильтра 3. Бачок тормозной жидкости 7. Масляный щуп 4. Аккумуляторная батарея 8. Бачок стеклоомывателя';
  const legend = parseNumberedLegend(text);
  assert.deepEqual(Object.keys(legend), ['1', '2', '3', '4', '5', '6', '7', '8']);
  assert.equal(legend['8'], 'Бачок стеклоомывателя');
  assert.equal(legend['5'], 'Блок предохранителей в моторном отсеке');
});

test('parses key legend verbatim without swapping labels 2 and 3', () => {
  const text = 'Кнопки ключа. 1. Кнопка запирания дверей; 2. Кнопка отпирания двери богажного отделения; 3. Кнопка отпирания двери; 4. Кнопка дистанционного запуска двигателя/определения местоположения автомобиля; 5. Запасной механический ключ. • Если вы не помните';
  const legend = parseNumberedLegend(text);
  assert.deepEqual(Object.keys(legend), ['1', '2', '3', '4', '5']);
  assert.equal(legend['1'], 'Кнопка запирания дверей');
  assert.equal(legend['2'], 'Кнопка отпирания двери богажного отделения');
  assert.equal(legend['3'], 'Кнопка отпирания двери');
  assert.equal(legend['5'], 'Запасной механический ключ');
});

test('filters procedural steps out of legend labels', () => {
  const steps = '1. Сдвиньте переключатель вперед или назад, чтобы отрегулировать продольное положение сиденья. 2. Переместите переключатель вверх или вниз, чтобы отрегулировать высоту подушки сиденья. 3. Когда автомобиль разблокирован, нажмите на правую сторону крышки, чтобы открыть ее';
  assert.deepEqual(parseNumberedLegend(steps), {});
});

test('rejects sparse leftovers of multilingual procedure steps masquerading as legend', () => {
  const mozaRu = '1. Прикрепите основание к монтажному кронштейну, используя 4 отверстия для винтов в основании. 2.Подключите шнур питания и шнур USB. 3. Включите устройство коротким нажатием. 4. Загрузите программу. 5. Обновляйте экосистему в один клик.';
  assert.deepEqual(parseNumberedLegend(mozaRu), {});
  const mozaEn = '1. Attach the base to the mounting bracket. 2. Connect the power connector. 3. Short press the power button. 5. One click updates the MOZA ecosystem';
  assert.deepEqual(parseNumberedLegend(mozaEn), {});
  // Even if intermediate steps are dropped by length, a non-contiguous set must not become legend.
  const gapped = '1. Крышка масла 4. Кнопка старт 5. Механический ключ';
  assert.deepEqual(parseNumberedLegend(gapped), {});
});

test('keeps page image folders isolated per database file', () => {
  assert.equal(pageImagesDirName('/data/manual.db'), 'page-images');
  assert.equal(pageImagesDirName('/data/kettle.db'), 'kettle-page-images');
  assert.equal(pageImagesDirName('/data/my.kettle.manual.db'), 'my.kettle.manual-page-images');
  assert.notEqual(pageImagesDirName('/data/kettle.db'), pageImagesDirName('/data/teapot.db'));
});

test('builds safe FTS prefix query and removes stop words', () => {
  const query = buildFtsQuery('Как проверить давление в шинах?');
  assert.equal(query.includes('как"'), false);
  assert.match(query, /"давление"\*/);
  assert.match(query, /"шинах"\*/);
  assert.equal(query.includes('OR OR'), false);
});
