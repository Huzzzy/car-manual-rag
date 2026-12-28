import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzePage, buildFtsQuery, chunkText, parseTocEntries, resolveDocumentTitle } from '../src/text.js';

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

test('builds safe FTS prefix query and removes stop words', () => {
  const query = buildFtsQuery('Как проверить давление в шинах?');
  assert.equal(query.includes('как"'), false);
  assert.match(query, /"давление"\*/);
  assert.match(query, /"шинах"\*/);
  assert.equal(query.includes('OR OR'), false);
});
