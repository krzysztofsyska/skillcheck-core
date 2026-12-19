// SC-016n (R3 #276, O3): a viewer who is denied a page must get the Polish not-found page,
// not Next.js's English default. Static check of app/not-found.tsx.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const file = new URL('../app/not-found.tsx', import.meta.url);

test('app/not-found.tsx exists', () => {
  assert.equal(existsSync(file), true);
});

test('not-found page uses Polish text and one message for missing and denied pages', () => {
  const source = readFileSync(file, 'utf8');
  assert.match(source, /Nie znaleziono strony/);
  assert.match(source, /Strona nie istnieje albo nie masz do niej dostępu\./);
  assert.match(source, /Wróć na stronę główną/);
  assert.match(source, /href="\/"/);
  assert.doesNotMatch(source, /could not be found/i);
});
