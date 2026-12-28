// ROADMAP SC-005bb (issue #1091): przy wgrywaniu wielu CV nierozpoznane imię i nazwisko nie może trafić do dostawcy AI.
// Prawdziwy buildExtraction, prawdziwa anonimizacja i prawdziwa trasa wgrywania; atrapy tylko dla bazy, sesji i next.
// Wszystkie dane są syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import * as authReadError from '../lib/auth-read-error.ts';
import * as bulk from '../lib/cv-bulk.ts';
import * as bulkExtract from '../lib/cv-bulk-extract.ts';
import * as cvOcr from '../lib/cv-ocr.ts';
import * as cvText from '../lib/cv-text.ts';

const { buildExtraction, BulkIntakeError, errorLabel } = bulk;
const extract = text => buildExtraction(text, 4, false, cvText.suggestRedaction);
const held = error => error instanceof BulkIntakeError && error.reason === 'bad_format';

// [nagłówek CV, imię, nazwisko]
const recognised = [
  ['Imię i nazwisko: Anna Testowa', 'Anna', 'Testowa'],
  ['Imię i nazwisko Anna Testowa', 'Anna', 'Testowa'],
  ['IMIĘ I NAZWISKO\nAnna Testowa', 'Anna', 'Testowa'],
  ['Imię i nazwisko: xymena qwerty', 'Xymena', 'Qwerty'],
  ['Nazwisko i imię: Testowa Anna', 'Anna', 'Testowa'],
  ['Imię: Anna\nNazwisko: Testowa', 'Anna', 'Testowa'],
  ['Name: Anna Testowa', 'Anna', 'Testowa'],
  ['Dane osobowe: Jan Przykładowy, ur. 1990', 'Jan', 'Przykładowy'],
  ['Kandydat: Xymena Qwerty', 'Xymena', 'Qwerty'],
  ['CV Jan Przykładowy', 'Jan', 'Przykładowy'],
  ['Nazywam się Jan Przykładowy i mam 10 lat doświadczenia', 'Jan', 'Przykładowy'],
  ['nazywam się jan przykładowy i szukam pracy', 'Jan', 'Przykładowy'],
  ['jan przykładowy\nprogramista', 'Jan', 'Przykładowy'],
  ['Jan Przykładowy, tel. 600 700 800', 'Jan', 'Przykładowy'],
  ['Curriculum Vitae\nMaria Anna de la Test', 'Maria', 'Anna de la Test'],
  ['Java Developer\nImię i nazwisko: Xymena Qwerty', 'Xymena', 'Qwerty'],
];
for (const [header, first, last] of recognised) {
  test(`rozpoznane i usunięte: ${JSON.stringify(header)}`, () => {
    const saved = extract(`${header}\nDoświadczenie: Excel, SQL`);
    assert.equal(saved.name_detected, true);
    assert.deepEqual([saved.first_name, saved.last_name], [first, last]);
    for (const part of [first, ...last.split(' ')].filter(word => word.length > 3)) {
      assert.ok(!saved.redacted_text.toLowerCase().includes(part.toLowerCase()), `${part} zostało w tekście`);
    }
    assert.match(saved.redacted_text, /Doświadczenie: Excel, SQL/, 'treść potrzebna do oceny zostaje');
  });
}

test('nazwisko z etykiety jest usuwane także wtedy, gdy wyżej stoi nazwa miasta', () => {
  const saved = extract('Zielona Góra\nanna testowa\nkucharz');
  assert.doesNotMatch(saved.redacted_text, /anna|testowa/i);
});

test('nazwisko potwierdzone adresem e-mail wygrywa z nazwą miasta', () => {
  const saved = extract('Zielona Góra\nXymena Qwerty | kucharz\nJan Przykładowy\njan.przykladowy@example.com');
  assert.deepEqual([saved.first_name, saved.last_name], ['Jan', 'Przykładowy']);
});

for (const text of [
  'Programista z doświadczeniem\nKontakt: 600 700 800\nExcel', // jest telefon, a nazwiska nie widać
  'Java Developer\nkontakt@example.com', // nagłówek stanowiska to nie nazwisko
  'J A N   P R Z Y K Ł A D O W Y\nkucharz',
  'qwer zxcvb\nkucharz', // imię spoza listy, małymi literami
  'Dane osobowe\nxymena qwerty\nkucharz',
]) {
  test(`nie da się wykluczyć nazwiska, plik nie idzie dalej: ${JSON.stringify(text)}`, () => {
    let saved = null;
    try { saved = extract(text); } catch (error) { assert.ok(held(error)); }
    if (saved) assert.doesNotMatch(saved.redacted_text, /xymena|qwerty/i, 'przeszedł tylko, jeśli nazwisko usunięto');
    if (!/xymena/.test(text)) assert.equal(saved, null, 'plik miał być zatrzymany');
  });
}

test('gdy usuwanie danych zawiedzie, plik z etykietą nazwiska jest zatrzymany', () => {
  assert.throws(() => buildExtraction('Imię i nazwisko: Anna Testowa\nExcel', 1, false, text => text), held);
});

for (const text of [
  'SQL\nDoświadczenie w analizach danych',
  'Doświadczenie: księgowość i kadry, Excel, 10 lat pracy w biurze rachunkowym',
  'Imię i nazwisko: nie podano\nJava, 5 lat',
  'Dane osobowe\nData urodzenia: 1990\nJava',
  'Kandydat: programista z doświadczeniem\nJava',
  'Profil zawodowy\nAnalityk danych z 5-letnim doświadczeniem\nJęzyki: angielski B2\nLiceum im. Adama Mickiewicza',
]) {
  test(`anonimowe CV przechodzi bez zmian: ${JSON.stringify(text)}`, () => {
    const saved = extract(text);
    assert.equal(saved.name_detected, false);
    assert.equal(saved.redacted_text, text);
    assert.deepEqual([saved.first_name, saved.last_name], ['Kandydat', 'nr 4']);
  });
}

test('osoba z referencji nie zatrzymuje CV z rozpoznanym kandydatem', () => {
  const lines = Array.from({ length: 20 }, (_, i) => `Projekt ${i + 1}: Excel`);
  const saved = extract(['Jan Przykładowy', ...lines, 'Referencje', 'Anna Testowa'].join('\n'));
  assert.equal(saved.first_name, 'Jan');
});

for (const contact of ['', 'jan.przykladowy@example.com\n']) {
  test(`podpisana osoba z referencji nie zastępuje kandydata${contact && ' (z e-mailem)'}`, () => {
    const saved = extract(`Jan Przykładowy\n${contact}Referencje\nImię i nazwisko: Anna Testowa\nDoświadczenie: Excel, SQL`);
    assert.deepEqual([saved.first_name, saved.last_name], ['Jan', 'Przykładowy']);
    assert.doesNotMatch(saved.redacted_text, /Jan|Przykładowy|Anna|Testowa/);
  });
}

test('stanowisko w jednej linii z nazwiskiem nie jest częścią nazwiska i zostaje w CV', () => {
  for (const line of ['Imię i nazwisko: Jan Przykładowy programista Java', 'Imię i nazwisko: Jan Przykładowy Programista Java']) {
    const saved = extract(`${line}\nDoświadczenie: programista Java`);
    assert.deepEqual([saved.first_name, saved.last_name], ['Jan', 'Przykładowy'], line);
    assert.match(saved.redacted_text, /Doświadczenie: programista Java/);
  }
  assert.doesNotMatch(extract('Imię i nazwisko: Jan Maria Kucharz\nExcel').redacted_text, /Kucharz/, 'nazwisko, które jest też zawodem');
});

test('tysiące różnych nazwisk w spreparowanym pliku nie blokują serwera', () => {
  const letters = n => String.fromCharCode(97 + n % 26, 97 + (n / 26 | 0) % 26, 97 + (n / 676 | 0) % 26);
  const text = Array.from({ length: 6000 }, (_, n) => `Name: Jan Q${letters(n)}`).join('\n').slice(0, 99_000);
  const started = Date.now();
  assert.throws(() => extract(text), held);
  assert.ok(Date.now() - started < 1500);
});

test('długi, złośliwy tekst nie blokuje serwera', () => {
  const started = Date.now();
  for (const piece of ['A-', 'A ', 'Jan ', 'Imię: ', 'Nazywam się ', 'CV\n', "A'"]) {
    try { extract(piece.repeat(1e5).slice(0, 99_990) + 'x'); } catch (error) { assert.ok(held(error)); }
  }
  assert.ok(Date.now() - started < 5000);
});

// --- trasa wgrywania -------------------------------------------------------------------------------------------------
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ids = { companyId: uuid(1), recruitmentId: uuid(2), batchId: uuid(3), itemId: uuid(4) };

async function upload(text) {
  const rpc = [], logs = [];
  const rows = {
    companies: { data: { owner_id: uuid(6) }, error: null }, company_members: { data: null, error: null },
    recruitments: { data: { id: ids.recruitmentId }, error: null },
  };
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: uuid(6) } }, error: null }) },
    from: table => { const q = { select: () => q, eq: () => q, maybeSingle: async () => rows[table] }; return q; },
    rpc: async (name, args) => {
      rpc.push({ name, args });
      if (name === 'cv_bulk_batch_status') return { data: { batch: { recruitment_id: ids.recruitmentId },
        items: [{ id: ids.itemId, position: 1, file_kind: 'txt', phase: 'awaiting_upload', error_reason: null }] }, error: null };
      return { data: { status: name === 'cv_bulk_register_item' ? 'queued' : 'error' }, error: null };
    },
  };
  const mocks = {
    'lib/supabase/server': { createClient: async () => client }, 'lib/auth-read-error': authReadError, 'lib/cv-bulk': bulk,
    'lib/cv-bulk-extract': bulkExtract, 'lib/cv-ocr': cvOcr, 'lib/cv-text': cvText, 'lib/cv-bulk-server': { pumpWithSession: async () => {} },
  };
  const file = fileURLToPath(new URL('../app/dashboard/[companyId]/recruitments/[recruitmentId]/bulk/[batchId]/items/[itemId]/route.ts', import.meta.url));
  const mod = new Module(file), req = createRequire(file);
  mod.filename = file;
  mod.require = id => id === 'next/server' ? { after: () => {} } : mocks[/\/(lib\/.+)$/.exec(id)?.[1]] ?? req(id);
  mod._compile(ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, file);
  const form = new FormData();
  form.set('file', new File([text], 'cv.txt', { type: 'text/plain' }));
  const original = console.error;
  console.error = (...args) => logs.push(args.join(' '));
  try {
    const response = await mod.exports.POST(new Request('http://localhost/x', { method: 'POST', body: form }), { params: Promise.resolve(ids) });
    return { status: response.status, body: await response.json(), rpc: rpc.filter(call => call.name !== 'cv_bulk_batch_status'), logs };
  } finally { console.error = original; }
}

test('trasa: plik bez pewności co do nazwiska nie jest zapisywany ani kolejkowany, miejsce wraca raz, log jest pusty', async () => {
  const result = await upload('Programista z doświadczeniem\nKontakt: 600 700 800\nExcel, SQL, Java');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { phase: 'error', error_reason: 'bad_format' });
  assert.deepEqual(result.rpc, [{ name: 'cv_bulk_fail_item', args: { target_item: ids.itemId, reason: 'bad_format' } }]);
  assert.deepEqual(result.logs, []);
});

test('trasa: nazwisko z etykiety nie wychodzi w tekście dla AI', async () => {
  const result = await upload('Imię i nazwisko: Anna Testowa\nDoświadczenie: Excel, SQL, Java');
  assert.equal(result.rpc.length, 1);
  assert.equal(result.rpc[0].name, 'cv_bulk_register_item');
  assert.doesNotMatch(result.rpc[0].args.extracted.redacted_text, /Anna|Testowa/i);
});

test('rekruter czyta, dlaczego plik stoi i co ma zrobić', () => {
  assert.match(errorLabel.bad_format, /imię i nazwisko/);
  assert.match(errorLabel.bad_format, /nic nie wysłaliśmy do analizy AI/);
  assert.match(errorLabel.bad_format, /dodaj kandydata i jego CV ręcznie i sprawdź tekst przed analizą/);
});
