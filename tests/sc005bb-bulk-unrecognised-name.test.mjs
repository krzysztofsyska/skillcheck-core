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
// Czas procesora, a nie zegara: test nie zależy od tego, jak zajęta jest maszyna.
const cpu = () => { const used = process.cpuUsage(); return (used.user + used.system) / 1000; };
const held = error => error instanceof BulkIntakeError && error.reason === 'bad_format';

// [nagłówek CV, imię, nazwisko]
const recognised = [
  ['Imię i nazwisko: Anna Testowa', 'Anna', 'Testowa'],
  ['Imię i nazwisko Anna Testowa', 'Anna', 'Testowa'],
  ['IMIĘ I NAZWISKO\nAnna Testowa', 'Anna', 'Testowa'],
  ['Imię i nazwisko: xymena qwerty', 'Xymena', 'Qwerty'],
  ['Nazwisko i imię: Testowa Anna', 'Anna', 'Testowa'],
  ['Imię: Anna\nNazwisko: Testowa', 'Anna', 'Testowa'],
  // Osobne pola decydują o kolejności, także gdy na liście imion jest tylko nazwisko (uwaga Codex w PR #1100).
  ['Imię: Jean\nNazwisko: Martin', 'Jean', 'Martin'],
  ['Imię: Martin\nNazwisko: Jean', 'Martin', 'Jean'],
  ['Nazwisko: Martin\nImię: Jean', 'Jean', 'Martin'],
  ['Imię: Jean Nazwisko: Martin', 'Jean', 'Martin'],
  ['Jean Martin\nImię: Jean\nNazwisko: Martin', 'Jean', 'Martin'],
  ['Imiona: Maria Anna\nNazwisko: Testowa', 'Maria Anna', 'Testowa'],
  // Nazwisko przeniesione do następnej linii i nazwisko z kilku słów przed imieniem (uwagi Codex w PR #1100).
  ['Imię: Anna\nNazwisko: Testowa-\nPrzykładowa', 'Anna', 'Testowa-Przykładowa'],
  ['Nazwisko\nTestowa -\nPrzykładowa\nImię: Anna', 'Anna', 'Testowa-Przykładowa'],
  ['Imię i nazwisko: Xymena Qwerty-\nTestowa', 'Xymena', 'Qwerty-Testowa'],
  ['Imię i nazwisko: anna testowa-\nprzykładowa', 'Anna', 'Testowa-Przykładowa'],
  ['Nazywam się Anna Testowa-\nPrzykładowa', 'Anna', 'Testowa-Przykładowa'],
  ['Nazwisko i imię: Testowa-\nPrzykładowa Anna', 'Anna', 'Testowa-Przykładowa'],
  ['Imię: Anna\nNazwisko: Testowa-\nTelefon: 600 700 800', 'Anna', 'Testowa'],
  ['Nazywam się Anna Testowa', 'Anna', 'Testowa'],
  ['Nazwisko i imię: Garcia Marquez Gabriel', 'Gabriel', 'Garcia Marquez'],
  ['Nazwisko i imię: Testowa Anna Maria', 'Anna', 'Maria Testowa'],
  ['Nazwisko i imię: van der Testowa Anna', 'Anna', 'van der Testowa'],
  ['NAZWISKO I IMIĘ RODOWICZ JAN', 'Jan', 'Rodowicz'],
  ['Imię i nazwisko Jan Kierownikowski', 'Jan', 'Kierownikowski'],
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
    for (const part of [first, ...last.split(/[ -]/)].filter(word => word.length > 3)) {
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
  const started = cpu();
  assert.throws(() => extract(text), held);
  assert.ok(cpu() - started < 1500);
});

test('długi, złośliwy tekst nie blokuje serwera', () => {
  const started = cpu();
  for (const piece of ['A-', 'A ', 'Jan ', 'Imię: ', 'Nazywam się ', 'CV\n', "A'"]) {
    try { extract(piece.repeat(1e5).slice(0, 99_990) + 'x'); } catch (error) { assert.ok(held(error)); }
  }
  assert.ok(cpu() - started < 5000);
});

// --- poprawki po recenzji PR #1100 --------------------------------------------------------------------------------------
const identity = saved => `${saved.first_name} ${saved.last_name}`;

// 1. Kandydatem nie zostaje nazwa z dalszej sekcji, gdy imienia z nagłówka nie ma na liście imion.
for (const [text, kept] of [
  ['Xymena Qwerty\nUmiejętności\nProgramowanie Julia\nExcel', /Programowanie Julia/],
  ['Xymena Qwerty\n600 700 800\nDoświadczenie\nHotel Maria, recepcja', /Hotel Maria, recepcja/],
  ['XYMENA QWERTY\nDOSWIADCZENIE\nBistro Maria\n600 700 800', /DOSWIADCZENIE/],
  ['Xymena Qwerty\nExperience\nMaria Cosmetics\n600 700 800', /Experience/],
  ['Xymena Qwerty\nMagazynier\nOpiekun: Anna Testowa', /Magazynier/],
  ['Xymena Qwerty\nReferencje\nAnna Testowa\nanna.testowa@example.com', /Referencje/],
]) {
  test(`kandydat pochodzi z nagłówka: ${JSON.stringify(text)}`, () => {
    const saved = extract(text);
    assert.equal(identity(saved), 'Xymena Qwerty');
    assert.doesNotMatch(saved.redacted_text, /Xymena|Qwerty/i);
    assert.match(saved.redacted_text, kept);
  });
}

// Opiekun o tym samym nazwisku pasuje do adresu e-mail kandydata (uwaga Codex w PR #1100).
for (const [text, candidate] of [
  ['Opiekun kandydata: Anna Nowak\nJan Nowak\njan.nowak@example.com\nDoświadczenie\nSQL', 'Jan Nowak'],
  ['Opiekun kandydata: Anna Nowak\njan nowak\njan.nowak@example.com\nDoświadczenie\nSQL', 'Jan Nowak'],
  ['Opiekun kandydata: Anna Nowak\nXymena Nowak\nx.nowak@example.com\nDoświadczenie\nSQL', 'Xymena Nowak'],
  ['Jan Nowak\njan.nowak@example.com\nImię i nazwisko opiekuna kandydata: Anna Nowak\nDoświadczenie: SQL', 'Jan Nowak'],
  ['Imię i nazwisko opiekuna kandydata: Anna Nowak\nJan Nowak\njan.nowak@example.com\nDoświadczenie: SQL', 'Jan Nowak'],
  ['Jan Nowak\nImię i nazwisko rodzica kandydata: Anna Nowak\nDoświadczenie: SQL', 'Jan Nowak'],
  ['Imię i nazwisko opiekuna kandydata:\nAnna Nowak\nJan Nowak\njan.nowak@example.com\nDoświadczenie: SQL', 'Jan Nowak'],
  ['Imię i nazwisko rodzica kandydata:\nAnna Nowak\nJan Nowak\njan.nowak@example.com\nDoświadczenie: SQL', 'Jan Nowak'],
  ['Imię i nazwisko opiekuna kandydata Anna Nowak\nJan Nowak\njan.nowak@example.com\nDoświadczenie: SQL', 'Jan Nowak'],
  ['Imię i nazwisko opiekuna kandydata\nAnna Nowak\nJan Nowak\njan.nowak@example.com\nDoświadczenie: SQL', 'Jan Nowak'],
  ['IMIĘ I NAZWISKO OPIEKUNA KANDYDATA\nAnna Nowak\nJan Nowak\njan.nowak@example.com\nDoświadczenie: SQL', 'Jan Nowak'],
  ['IMIĘ I NAZWISKO OPIEKUNA KANDYDATA ANNA NOWAK\nJan Nowak\njan.nowak@example.com\nDoświadczenie: SQL', 'Jan Nowak'],
  ['Imię i nazwisko (opiekuna kandydata): Anna Nowak\nJan Nowak\njan.nowak@example.com\nDoświadczenie: SQL', 'Jan Nowak'],
  // A separate line with the same full name is still a distinct candidate signal.
  ['Imię i nazwisko opiekuna kandydata:\nAnna Nowak\nAnna Nowak\nanna.nowak@example.com\nDoświadczenie: SQL', 'Anna Nowak'],
  ['Opiekun klienta: Anna Nowak\nanna.nowak@example.com\nDoświadczenie\nSQL', 'Anna Nowak'],
]) {
  test(`opiekun nie zastępuje kandydata: ${JSON.stringify(text)}`, () => {
    const saved = extract(text);
    assert.equal(identity(saved), candidate);
    assert.doesNotMatch(saved.redacted_text, /Anna|Jan|Xymena|Nowak/i);
  });
}

test('samo imię i nazwisko opiekuna kandydata nie wystarcza do ustalenia kandydata', () => {
  for (const label of [
    'Imię i nazwisko opiekuna kandydata: Anna Nowak',
    'Imię i nazwisko opiekuna kandydata:\nAnna Nowak',
    'Imię i nazwisko opiekuna kandydata Anna Nowak',
    'Imię i nazwisko opiekuna kandydata\nAnna Nowak',
    'IMIĘ I NAZWISKO OPIEKUNA KANDYDATA\nAnna Nowak',
    'IMIĘ I NAZWISKO OPIEKUNA KANDYDATA ANNA NOWAK',
    'Imię i nazwisko (opiekuna kandydata): Anna Nowak',
    'Imię i nazwisko rodzica kandydata:\nAnna Nowak',
  ]) {
    for (const contact of ['', '\nanna.nowak@example.com']) {
      assert.throws(() => extract(`${label}${contact}\nDoświadczenie: SQL`), held);
    }
  }
});

// Nazwisko, które jest też znanym imieniem, nie odwraca kolejności wskazanej etykietą albo adresem (uwaga Codex w PR #1100).
for (const [text, first, last] of [
  ['First name and last name: Jean Martin\nDoświadczenie: SQL', 'Jean', 'Martin'],
  ['Imię i nazwisko: Jean Martin\nDoświadczenie: SQL', 'Jean', 'Martin'],
  ['Jean Martin\njean.martin@example.com\nDoświadczenie: SQL', 'Jean', 'Martin'],
  ['Imię i nazwisko: Kowalski Jan\nDoświadczenie: SQL', 'Jan', 'Kowalski'],
  ['Kowalski Jan\nkowalski.jan@example.com\nDoświadczenie: SQL', 'Jan', 'Kowalski'],
  ['Nazwisko i imię: Jean Martin\nDoświadczenie: SQL', 'Martin', 'Jean'],
  ['Nazwisko i imię: Martin Jean\njean.martin@example.com\nDoświadczenie: SQL', 'Jean', 'Martin'],
  ['Nazwisko i imię: Martin Jean\nDoświadczenie: SQL', 'Jean', 'Martin'],
  ['Last name and first name: Martin Jean\nDoświadczenie: SQL', 'Jean', 'Martin'],
]) {
  test(`kolejność imienia i nazwiska: ${JSON.stringify(text)}`, () => {
    const saved = extract(text);
    assert.deepEqual([saved.first_name, saved.last_name], [first, last]);
    assert.doesNotMatch(saved.redacted_text, /Jean|Martin|Kowalski|Jan/i);
  });
}

// Zwykłe CV nie są zatrzymywane (dwie uwagi Codex w PR #1100).
for (const [text, candidate, kept] of [
  ['Jan Kowalski\nO mnie\nNazywam się Jan Kowalski. Posiadam doświadczenie w analizie danych.\nSQL', 'Jan Kowalski', /Posiadam doświadczenie/],
  ['Nazywam się Jan Kowalski. Mam 30 lat.\nSQL', 'Jan Kowalski', /Mam 30 lat/],
  ...['', ':'].map(colon => [`John Smith\njohn.smith@example.com\nWork experience\nName and address of employer${colon}\nMicrosoft Corporation, London\nMain activities: SQL, Python`, 'John Smith', /Microsoft Corporation, London/]),
  ['John Smith\njohn.smith@example.com\nEducation\nName and type of organisation providing education and training\nOxford Brookes\nSQL', 'John Smith', /Oxford Brookes/],
]) {
  test(`zwykłe CV przechodzi: ${JSON.stringify(text)}`, () => {
    const saved = extract(text);
    assert.equal(identity(saved), candidate);
    assert.doesNotMatch(saved.redacted_text, /Kowalski|Smith/i);
    assert.match(saved.redacted_text, kept);
  });
}
for (const text of [
  'Nazywam się Anna Maria. Kowalska jest moim nazwiskiem.\nSQL',
  'Nazywam się Jan Kowalski Qwerty. Posiadam doświadczenie.\nSQL',
  'Name and address of candidate: Xymena Qwerty Testowa, London\nSQL',
]) {
  test(`nazwisko nie przechodzi: ${JSON.stringify(text)}`, () => {
    let saved;
    try { saved = extract(text); } catch (error) { assert.ok(held(error)); return; }
    assert.doesNotMatch(saved.redacted_text, /Kowalsk|Qwerty|Xymena|Testowa/i);
  });
}

test('CV w dwóch kolumnach: nazwisko pod sekcjami z boku jest rozpoznane', () => {
  const saved = extract('KONTAKT\n600 700 800\nUMIEJĘTNOŚCI\nMicrosoft Excel\nJAN PRZYKŁADOWY\nHandlowiec');
  assert.equal(identity(saved), 'Jan Przykładowy');
  assert.match(saved.redacted_text, /Microsoft Excel/);
});

// Dwie linie nagłówka mogą być nazwiskiem: zły kandydat nie może zostać zapisany po cichu.
for (const [text, expected] of [
  ['Xymena Qwerty\nMaria Cosmetics\nExcel', 'Xymena Qwerty'],
  ['Xymena Qwerty\nMaria Testowa\nExcel', null],
  ['Xymena Kucharz\nMaria Testowa\nExcel', null],
  ['Truck Driver\nXymena Qwerty\nExcel', null],
  ['Truck Driver\nXymena Qwerty\nxymena.qwerty@example.com', 'Xymena Qwerty'],
  ['Maria Cosmetics\nXymena Qwerty\nExcel', 'Xymena Qwerty'],
  ['Xymena Qwerty\nStanisława Staszica 12/4, Warszawa\n600 700 800', 'Xymena Qwerty'],
  ['Opiekun: Anna Wzorcowa\nXymena Qwerty\nExcel', 'Xymena Qwerty'],
  ['Xymena Qwerty\nKierownik Sklepu\nMicrosoft Excel', 'Xymena Qwerty'],
  ['Obróbka Skrawaniem\nJan Przykładowy\n600 700 800', null],
  ['Obróbka Skrawaniem\nHandlowiec | Jan Przykładowy', null],
  ['Xymena Qwerty\nMaria Testowa\nxymena.qwerty@example.com', 'Xymena Qwerty'],
  ['Obróbka Skrawaniem\nJan Przykładowy\njan.przykladowy@example.com', 'Jan Przykładowy'],
  ['Kierownik Sprzedaży\nMaria Testowa', 'Maria Testowa'],
  ['Kierownik Sklepu\nMaria Testowa', 'Maria Testowa'],
  ['Specjalista ds. Kadr\nAnna Testowa', 'Anna Testowa'],
  ['Grafika Komputerowa\nAnna Testowa', 'Anna Testowa'],
  ['Zielona Góra\nAnna Testowa', 'Anna Testowa'],
  ['Jan Przykładowy | Handlowiec\nZielona Firma', 'Jan Przykładowy'],
]) {
  test(`dwie możliwe osoby w nagłówku: ${JSON.stringify(text)}`, () => {
    if (!expected) { assert.throws(() => extract(text), held); return; }
    const saved = extract(text);
    assert.equal(identity(saved), expected);
    for (const word of expected.split(' ')) assert.ok(!saved.redacted_text.includes(word));
  });
}

for (const [header, expected] of [
  ['Xymena van der Qwerty', 'Xymena van der Qwerty'], ['XYMENA VON QWERTY', 'Xymena von Qwerty'], ['mgr Xymena de Qwerty', 'Xymena de Qwerty'],
  ['Anna van der Testowa', 'Anna van der Testowa'], ['van der Testowa Anna', 'Anna van der Testowa'], ['Imię i nazwisko: Xymena van der Qwerty', 'Xymena van der Qwerty'],
]) {
  test(`cząstka nazwiska znika razem z nazwiskiem: ${header}`, () => {
    const saved = extract(`${header}\nDoświadczenie de facto w La Playa`);
    assert.equal(identity(saved), expected);
    assert.doesNotMatch(saved.redacted_text.split('\n')[0], /\b(?:van|der|von|de|Xymena|Qwerty|Anna|Testowa)\b/i);
    assert.match(saved.redacted_text, /Doświadczenie de facto w La Playa/);
  });
}

// 2. Nazwisko kandydata nie zostaje w tekście dla AI.
for (const [header, expected] of [
  ['mgr inż. Jan Przykładowy', 'Jan Przykładowy'],
  ['mgr inż. Xymena Qwerty', 'Xymena Qwerty'],
  ['Jan Pan', 'Jan Pan'],
  ['JAN PAN', 'Jan Pan'],
  ['Anna Lek', 'Anna Lek'],
  ['mgr inż. Xymena Pan', 'Xymena Pan'],
  ['Kandydat Pan Jan Przykładowy', 'Jan Przykładowy'],
  ['dr hab. n. med. Xymena Qwerty', 'Xymena Qwerty'],
  ['1. Xymena Qwerty', 'Xymena Qwerty'],
  ['Jan M. Przykładowy', 'Jan Przykładowy'],
  ['Jan „Janek” Przykładowy', 'Jan Janek Przykładowy'],
  ['JAN\nPRZYKŁADOWY', 'Jan Przykładowy'],
  ['Anna Testowa - Przykładowa', 'Anna Testowa'],
  ['LUKASZ PRZYKLADOWY', 'Lukasz Przykladowy'],
  ['Xymena Qwerty, ul. Polna 5', 'Xymena Qwerty'],
  ['Xymena Qwerty Specjalista ds. sprzedaży', 'Xymena Qwerty'],
  ['Jan Przykładowy | Java Developer', 'Jan Przykładowy'],
  ['Imię / nazwisko: Xymena Qwerty', 'Xymena Qwerty'],
  ['Imię, nazwisko: Xymena Qwerty', 'Xymena Qwerty'],
  ['1. Imię i nazwisko: Xymena Qwerty', 'Xymena Qwerty'],
  ['Imię i nazwisko kandydata: Xymena Qwerty', 'Xymena Qwerty'],
  ['IMIĘ I NAZWISKO KANDYDATA/KI:\nXYMENA QWERTY', 'Xymena Qwerty'],
  ['Imię i nazwisko (kandydata): dr Xymena Qwerty', 'Xymena Qwerty'],
  ['Nazwisko, imię: Qwerty, Xymena', 'Xymena Qwerty'],
  ['Imię: Xymena Nazwisko: Qwerty', 'Xymena Qwerty'],
  ['Imię | Nazwisko | Wiek\nXymena | Qwerty | 30', 'Xymena Qwerty'],
  ['Imię i nazwisko\txymena qwerty', 'Xymena Qwerty'],
  ['Candidate name: Xymena Qwerty', 'Xymena Qwerty'],
  ['First name, last name: Xymena Qwerty', 'Xymena Qwerty'],
]) {
  // Osoba z referencji nie może wyłączyć sprawdzania.
  for (const end of ['', '\nReferencje\nImię i nazwisko: Anna Wzorcowa', '\n600 700 800\nReferencje\nImię i nazwisko: Anna Wzorcowa']) {
    test(`nazwisko usunięte: ${JSON.stringify(header + end)}`, () => {
      const saved = extract(`${header}\nExcel${end}`);
      assert.equal(identity(saved), expected);
      assert.doesNotMatch(saved.redacted_text, /(?<!\p{L})(?:Jan|Janek|Przyk[łl]adow[ya]|Xymena|Qwerty|Lukasz|Anna|Testowa|Wzorcowa)(?!\p{L})/iu);
      assert.match(saved.redacted_text, /Excel/);
    });
  }
}

for (const text of [
  'xymena qwerty\n600 700 800\nReferencje\nImię i nazwisko: Anna Testowa',
  'xymena qwerty\nDoświadczenie\nExcel\nImię i nazwisko: Anna Testowa',
  'xymena qwerty\nOpiekun: Anna Testowa\n600 700 800',
  'Umiejętności\nExcel\nImię i nazwisko opiekuna: Anna Testowa\n600 700 800',
  'tech. bud. Xymena Qwerty\nReferencje\nImię i nazwisko: Anna Testowa',
  'J. Przykładowy\nExcel',
  'XYMENA\nQWERTY\nExcel',
  'Imię i nazwisko: A. Testowa\nExcel',
]) {
  test(`nazwisko innej osoby nie wystarcza, plik jest zatrzymany: ${JSON.stringify(text)}`, () => assert.throws(() => extract(text), held));
}

// 3. Patroni ulic i instytucji nie zatrzymują zwykłych CV.
for (const place of [
  'ul. Jana Pawła II 5, Warszawa', 'Jana Pawła II 5, Warszawa', 'al. Aleksandra Fredry 3', 'os. Stanisława Augusta 3', 'pl. Daniela Testowego 4',
  'UL. JANA PAWŁA II 5', 'Liceum im. Stanisława Staszica', 'LO IM. KS. STANISŁAWA STASZICA', 'Technikum im. gen. Stanisława Maczka',
  'Szpital im. Jana Pawła II', 'Szpital Jana Pawła II, oddział', 'Uniwersytet Jana Kochanowskiego', 'Parafia św. Stanisława Kostki',
]) {
  test(`patron nie jest kandydatem: ${place}`, () => {
    const filler = Array.from({ length: 15 }, (_, i) => `Zadanie ${i + 1}: Excel`).join('\n');
    for (const text of [`Xymena Qwerty\n${place}\n600 700 800\nxq12@example.com`, `Xymena Qwerty\n600 700 800\n${filler}\n${place}`]) {
      const saved = extract(text);
      assert.equal(identity(saved), 'Xymena Qwerty');
      assert.ok(saved.redacted_text.includes(place));
    }
    const anonymous = `Doświadczenie: opieka, 5 lat\n${place}`;
    assert.equal(extract(anonymous).redacted_text, anonymous);
    assert.equal(extract(anonymous).name_detected, false);
  });
}

test('nazwisko w mianowniku po „ul.” nie jest uznane za patrona', () => {
  assert.doesNotMatch(extract('Handlowiec\nul. Polna 3 Jan Przykładowy').redacted_text, /Jan|Przykładowy/);
});

// 4. Po nazwisku z nagłówka dalsze sekcje zostają bez zmian.
for (const sections of [
  'Umiejętności\nProgramowanie Julia\nProgramowanie Python\nDoświadczenie: analiza danych',
  'DOŚWIADCZENIE\nHotel Maria, recepcja\nHotel Polski',
  'Kursy\nAkademia Julia\nSkills\nMaria Cosmetics',
]) {
  test(`treść sekcji zostaje w CV: ${JSON.stringify(sections)}`, () => {
    const saved = extract(`Jan Kowalski\n${sections}`);
    assert.equal(identity(saved), 'Jan Kowalski');
    assert.equal(saved.redacted_text, `[DANE OSOBOWE] [DANE OSOBOWE]\n${sections}`);
  });
}

test('powtarzane fragmenty etykiet, tytułów i adresów nie blokują serwera', () => {
  for (const piece of ['ul. Jana ', '1. ', 'mgr ', 'J. ', 'Imię (', 'Imię: a ', 'Imię|Nazwisko\n', 'Xx Yy - ', '(Aa', 'z domu ', 'Jan\t', 'Szpital Jana ', 'Referencje\n']) {
    const started = cpu();
    try { extract(piece.repeat(1e5).slice(0, 99_990) + 'x'); } catch (error) { assert.ok(held(error)); }
    assert.ok(cpu() - started < 1500, piece);
  }
});

// --- po etykiecie: całe nazwisko jest przeczytane i usunięte albo plik jest zatrzymany ------------------------------------
const rest = '\nDoświadczenie\nExcel, SQL';
for (const text of [
  // Imię spoza listy i dalsze dane w tej samej linii.
  'Dane osobowe: Xymena Qwerty, ur. 1990', 'Kandydat: Mykhailo Testenko, ur. 1990', 'CV: Brajan Kowalski, ur. 1990',
  'Dane osobowe: Brajan Kowalski ur. 1990', 'Dane osobowe: ur. 1990, Brajan Kowalski', 'CV - Brajan Kowalski - Kierowca', 'CV 2024 Brajan Kowalski',
  'Aplikant: Brajan Kowalski, ur. 1990', 'CV Kowalski', 'Kandydat: brajan kowalski, ur. 1990', 'Imię i nazwisko: Kowalski, Brajan, ur. 1990', 'Name: Kowalski, Brajan',
  // Nie wolno też zapisać „Truck Driver” jako kandydata.
  'Dane osobowe: Brajan Kowalski, ur. 1990\nTruck Driver\n600 700 800', 'Kandydat: brajan kowalski\nTruck Driver', 'Imię:\nJan\nNazwisko:\nKucharz\nTruck Driver',
  // Nazwisko przechodzi do następnej linii.
  'Imię i nazwisko: Anna Kowalska-\nKucharz\nTelefon: 600 700 800\nanna.kowalska@example.com',
  'Imię i nazwisko: Anna Kowalska\u2011\nKucharz', 'Imię i nazwisko: Anna Kowalska\u00AD\nKucharz',
  'Imię i nazwisko: Anna Maria\nKowalska\nTelefon: 600 700 800\nanna.kowalska@example.com', 'Imię i nazwisko: Anna Maria\nKucharz',
  'Imię i nazwisko: Jan van der\nTestowy', 'Imię i nazwisko: Anna\nKowalska', 'Imię i nazwisko: Anna\n\nKowalska', 'Imię i nazwisko:\nXymena\nQwerty',
  'Dane osobowe\nXymena\nQwerty', 'Imię i nazwisko: Anna Kowalska\n-Nowak', 'Imię i nazwisko: Anna Kowalska\n- Nowak, ur. 1990', 'Imię i nazwisko: Anna Kowalska\nNowak',
  'CV\nAnna Kowalska\nNowak', 'Nazwisko: Kowalska\nNowak\nImię: Anna', 'Nazywam się Brajan\nKowalski i mam 30 lat', 'Imię i nazwisko: Brajan K.\nKowalski',
  'Imię i nazwisko | Anna Kowalska\n-Nowak | kucharz', 'Imię i nazwisko: Brajan | Kowalski',
  // Reszta nazwiska w tej samej linii.
  'Imię i nazwisko: Anna Kowalska vel Nowak', 'Imię i nazwisko: Anna Kowalska / Nowak', 'Mam na imię Brajan, a na nazwisko Kowalski', 'Imię i nazwisko: B r a j a n',
]) {
  test(`po etykiecie nie ma całego nazwiska, plik jest zatrzymany: ${JSON.stringify(text)}`, () => assert.throws(() => extract(text + rest), held));
}

for (const [text, expected] of [
  ['Imię i nazwisko: Anna Kowalska\u2011\nNowak', 'Anna Kowalska-Nowak'],
  ['Imię i nazwisko: Anna Kowalska\u00AD\nNowak', 'Anna Kowalska-Nowak'],
  ['Imię i nazwisko: Anna\u00ADmaria Kowalska', 'Annamaria Kowalska'],
  ['Imię i nazwisko\nKowalska Anna (30 lat)\nTruck Driver', 'Anna Kowalska'],
  ['Imię: Anna\nDrugie imię: Maria\nNazwisko: Kowalska', 'Anna Kowalska'],
  // Świadomy wybór: pod całym nazwiskiem znany zawód albo linia z kilku słów to dalsza treść CV.
  ['Imię i nazwisko: Anna Kowalska\nKucharz', 'Anna Kowalska'],
  ['Imię i nazwisko: Anna Kowalska\nTruck Driver', 'Anna Kowalska'],
  ['Imię i nazwisko: Anna Kowalska\nWarszawa', 'Anna Kowalska'],
  ['Imię i nazwisko: Anna Kowalska\nul. Polna 5, Kraśnik', 'Anna Kowalska'],
  ['CV\nJan Kowalski\nHydraulik', 'Jan Kowalski'],
  ['CV\nJan Kowalski\nKraśnik, ul. Polna 5', 'Jan Kowalski'],
  ['Dane osobowe\nJan Kowalski\n- komunikatywność', 'Jan Kowalski'],
]) {
  test(`po etykiecie jest całe nazwisko, plik przechodzi: ${JSON.stringify(text)}`, () => {
    const saved = extract(text + rest);
    assert.equal(identity(saved), expected);
    assert.doesNotMatch(saved.redacted_text, /Anna|Maria|Kowalsk|Nowak|Jan(?!\p{L})/iu);
    assert.match(saved.redacted_text, /Doświadczenie\nExcel, SQL/);
  });
}

for (const text of [
  'CV: Python Developer', 'CV Magazynier', 'CV Europass', 'CV: Obsługa Klienta, Excel', 'CV\nKierowca kat. B', 'Dane osobowe\nTelefon: brak', 'Dane osobowe\nMężczyzna, 30 lat',
  'Imię i nazwisko:', 'Imię i nazwisko: ........', 'Imię i nazwisko: XXX', 'Imię:\nNazwisko:\nKucharz', 'Kandydat: K-17', 'Kandydat na stanowisko: Kierowca', 'Imię ojca: brak',
  'Dane osobowe przetwarzane zgodnie z RODO',
]) {
  test(`po etykiecie nie ma nazwiska, CV przechodzi bez zmian: ${JSON.stringify(text)}`, () => {
    const saved = extract(text + rest);
    assert.equal(saved.redacted_text, text + rest);
    assert.equal(saved.name_detected, false);
  });
}

// Nazwisko w nagłówku bez etykiety też może przechodzić do następnej linii.
const header = '\nTelefon: 600 700 800\nanna.kowalska@example.com' + rest;
for (const text of [
  'Anna Kowalska\n-Nowak', 'Anna Kowalska\n\u2011Nowak', 'Anna Kowalska\n\u00ADNowak', 'Anna Kowalska\n–Nowak', 'Anna Kowalska\n- Nowak', 'Anna Kowalska\n-Kucharz', 'Anna Kowalska\n-Nowak\n- Excel',
  'Anna Kowalska-\nKucharz', 'Anna Kowalska\u2011\nKucharz', 'Anna Kowalska\u00AD\nKucharz', 'Xymena Qwerty-\nKucharz',
  'Anna Maria\nKowalska', 'Brajan Maria\nKowalski', 'Jan van der\nTestowy', 'Anna\nMaria Kowalska', 'Brajan\nvan der Kowalski', 'ANNA\nKOWALSKA\n-NOWAK', 'mgr Anna Kowalska\n-Nowak', 'CV\nAnna Kowalska\n-Nowak',
]) {
  test(`nazwisko z nagłówka przechodzi do następnej linii, plik jest zatrzymany: ${JSON.stringify(text)}`, () => {
    for (const end of [header, rest]) assert.throws(() => extract(text + end), held);
  });
}

for (const [text, expected] of [
  ['Anna Kowalska-\nNowak', 'Anna Kowalska-Nowak'], ['Anna Kowalska\u2011\nNowak', 'Anna Kowalska-Nowak'], ['Anna Kowalska\u00AD\nNowak', 'Anna Kowalska-Nowak'],
]) {
  test(`nazwisko z nagłówka w dwóch liniach jest usunięte w całości: ${JSON.stringify(text)}`, () => {
    const saved = extract(text + header);
    assert.equal(identity(saved), expected);
    assert.doesNotMatch(saved.redacted_text, /Anna|Kowalska|Nowak/i);
  });
}

// Punkt listy, stanowisko albo miasto pod nazwiskiem to zwykła treść CV.
for (const below of ['- Excel', '- Księgowa', '- Komunikatywność\n- Punktualność', '-Komunikatywność\n-Punktualność', '-Excel', '– Kierowca –', '• Excel', 'Spawaczka', 'Kraśnik', 'Kraśnik, ul. Polna 5']) {
  test(`treść pod nazwiskiem z nagłówka nie zatrzymuje CV: ${JSON.stringify(below)}`, () => {
    for (const end of [header, rest]) {
      const saved = extract(`Anna Kowalska\n${below}${end}`);
      assert.equal(identity(saved), 'Anna Kowalska');
      assert.ok(saved.redacted_text.includes(below), 'treść zostaje');
      assert.doesNotMatch(saved.redacted_text, /Anna|Kowalska/);
    }
  });
}

// --- poprawki po werdykcie na 10cd837 -----------------------------------------------------------------------------------
const noName = /Brajan|Kowalski|Mykhailo|Shevchenko|Kucharz|Xymena|Qwerty|Testowa/i;
const heldOrClean = text => {
  let saved;
  try { saved = extract(text); } catch (error) { assert.ok(held(error)); return; }
  assert.doesNotMatch(saved.redacted_text, noName, 'przeszedł tylko, jeśli nazwisko usunięto');
  assert.doesNotMatch(identity(saved), /Truck|Driver|Leader|Designer|Informacje|Dane/i, 'kandydatem nie zostaje zawód ani tytuł sekcji');
};

// 1. Inne nazwy danych osobowych działają jak „Dane osobowe”.
for (const name of ['Dane personalne', 'Personalia', 'Informacje osobiste', 'Dane podstawowe', 'DANE PERSONALNE', 'Podstawowe informacje', 'Dane personalne kandydata',
  'Informacje o kandydacie', 'Moje dane', 'Dane osobowe i kontaktowe', 'Personal info', 'Basic information']) {
  test(`etykieta danych osobowych: ${name}`, () => {
    for (const text of [`${name}: Brajan Kowalski, ur. 1990`, `${name} - Brajan Kowalski, ur. 1990`, `${name}\nBrajan Kowalski, ur. 1990`, `${name}: Brajan Kucharz`]) heldOrClean(text + rest);
    for (const text of [`Truck Driver\n${name}: Brajan Kowalski\n600 700 800\nx77@example.com`, `${name}: Brajan Kowalski`, `${name} | Brajan Kowalski | ur. 1990`]) {
      const saved = extract(text + rest);
      assert.equal(identity(saved), 'Brajan Kowalski');
      assert.doesNotMatch(saved.redacted_text, noName);
    }
  });
}
for (const text of ['Dane personalne: nie podano', 'Dane personalne\nTelefon: brak', 'Dane podstawowe\nMagazynier', 'Informacje o sobie: komunikatywny, punktualny',
  'Informacje Osobiste\nExcel', 'Personalia: Mężczyzna, 30 lat', 'Dane personalne przetwarzane zgodnie z RODO']) {
  test(`etykieta danych osobowych bez nazwiska, CV przechodzi bez zmian: ${JSON.stringify(text)}`, () => {
    const saved = extract(text + rest);
    assert.equal(saved.redacted_text, text + rest);
    assert.equal(saved.name_detected, false);
  });
}

// 2. Zawód w nagłówku nie zasłania nazwiska, obok którego stoją inne dane.
for (const [text, expected] of [
  ['Mykhailo Shevchenko, ur. 1990\nTeam Leader', 'Mykhailo Shevchenko'],
  ['Mykhailo Shevchenko | kucharz\nWeb Designer', 'Mykhailo Shevchenko'],
  ['MYKHAILO SHEVCHENKO (30 lat)\nTEAM LEADER\n600 700 800', 'Mykhailo Shevchenko'],
]) {
  test(`nazwisko nad zawodem: ${JSON.stringify(text)}`, () => {
    const saved = extract(text + rest);
    assert.equal(identity(saved), expected);
    assert.doesNotMatch(saved.redacted_text, /Mykhailo|Shevchenko/i);
    assert.match(saved.redacted_text, /Team Leader|Web Designer/i, 'zawód zostaje w CV');
  });
}
for (const text of [
  'Magazynier\nBrajan Kowalski, ur. 1990', 'Team Leader\nBrajan Kowalski, ur. 1990', 'Magazynier\nBrajan Kowalski (30 lat)', 'Magazynier\nBrajan Kowalski - Kraków',
  'Magazynier\nBrajan Kowalski; 30 lat', 'Magazynier\nBrajan Kowalski / Kraków', 'Magazynier\nBrajan Kowalski ur. 1990', 'Web Designer\nmagazynier | Brajan Kowalski',
  'Magazynier\nKowalski, Brajan, ur. 1990', 'Magazynier\nB. Kowalski, ur. 1990', 'Magazynier\nur. 1990, Brajan Kowalski', 'Kierowca Brajan Kowalski, ur. 1990',
  'Magazynier\nMykhailo Kucharz, ur. 1990', 'Magazynier\nDane kontaktowe: Brajan Kowalski, ur. 1990', 'Team Leader\nBRAJAN\nKOWALSKI', 'Magazynier\nBrajan\nKowalski',
  'Truck Driver\nBrajan Kucharz', 'Informacje Osobiste\nTruck Driver\nBrajan Kowalski, ur. 1990', 'Kandydat: Truck Driver\nBrajan Kowalski, ur. 1990',
  // Małe litery: „Truck Driver” ma kształt nazwiska, więc sam telefon nie wystarczał do zatrzymania.
  'Truck Driver\nbrajan kowalski\n600 700 800', 'Truck Driver\nbrajan kowalski', 'Truck Driver\nxymena qwerty\n600 700 800', 'Truck Driver\nbrajan kowalski 600 700 800',
  'Truck Driver\nbrajan\nkowalski\n600 700 800', 'Kierowca Autobusu\nbrajan kowalski\n600 700 800', 'Obróbka Skrawaniem\nbrajan kowalski\n600 700 800', 'Handlowiec\nbrajan kowalski',
  'Handlowiec\nxymena qwerty, ur. 1990', 'xymena qwerty, Kraków\nHandlowiec',
]) {
  test(`zawód zasłania nazwisko, plik jest zatrzymany: ${JSON.stringify(text)}`, () => assert.throws(() => extract(text + rest), held));
}
for (const text of ['Magazynier\nObsługa Wózka, Excel', 'Web Designer\nAdobe Photoshop, Figma', 'Kierowca kat. C\nNowa Dęba, woj. podkarpackie', 'kuchnia włoska\n600 700 800',
  'praca zmianowa', 'Kierownik Działu Zakupów', 'Doświadczony Kucharz', 'język polski i angielski', 'Nowy Sącz, woj. małopolskie']) {
  test(`zwykłe CV z nieznanym imieniem przechodzi: ${JSON.stringify(text)}`, () => {
    const saved = extract(`Mykhailo Shevchenko\n${text}${rest}`);
    assert.equal(identity(saved), 'Mykhailo Shevchenko');
    for (const word of text.replace('600 700 800', '').split('\n')) assert.ok(saved.redacted_text.includes(word), 'treść zostaje');
  });
}

// 3. Odgadywana kolejność: zostaje jak w CV, chyba że pierwsze słowo wygląda na nazwisko albo adres mówi inaczej.
for (const [text, first, last] of [
  ['Jean Martin', 'Jean', 'Martin'], ['Jean Martin\nj.martin@example.com', 'Jean', 'Martin'], ['Jean Martin\njmartin@example.com', 'Jean', 'Martin'],
  ['Jean Martin\nx77@example.com', 'Jean', 'Martin'], ['JEAN MARTIN\n600 700 800', 'Jean', 'Martin'], ['Jean Martin, ur. 1990', 'Jean', 'Martin'],
  ['Jean Paul Martin', 'Jean', 'Paul Martin'], ['Dane osobowe: Jean Martin', 'Jean', 'Martin'],
  ['Kowalski Jan', 'Jan', 'Kowalski'], ['Kowalski Jan\nj.kowalski@example.com', 'Jan', 'Kowalski'], ['Nowak Jan\n600 700 800', 'Jan', 'Nowak'],
  ['Shevchenko Anna', 'Anna', 'Shevchenko'], ['Zając Anna\na.zajac@example.com', 'Anna', 'Zając'], ['Zając Anna\nanna.zajac@example.com', 'Anna', 'Zając'],
]) {
  test(`odgadywana kolejność: ${JSON.stringify(text)}`, () => {
    const saved = extract(text + rest);
    assert.deepEqual([saved.first_name, saved.last_name], [first, last]);
    assert.doesNotMatch(saved.redacted_text, /Jean|Paul|Martin|Kowalski|Nowak|Jan(?!\p{L})|Anna|Zając|Shevchenko/iu);
  });
}

test('powtarzane linie nagłówka i nowe etykiety nie blokują serwera', () => {
  for (const piece of ['ab cd, ', 'Ab Cd, ', 'Dane personalne: ', 'moje dane ', 'informacje osobiste i ', 'ur. ', '20 lat ', 'ab: ', 'Truck Driver\nab cd ', ' ']) {
    const started = cpu();
    try { extract(`Truck Driver\n${piece.repeat(1e5)}`.slice(0, 99_990) + 'x'); } catch (error) { assert.ok(held(error)); }
    assert.ok(cpu() - started < 1500, piece);
  }
});

// --- uwagi Codex do 00bfbe5: nazwisko, które jest też tytułem, i imię jak w naszym znaczniku --------------------------------
const word = value => new RegExp(`(?<!\\p{L})(?:${value.split(/[ -]/).filter(part => part.length > 2 || part === 'Dr').join('|')})(?!\\p{L})`, 'iu');
for (const [name, first, last] of [
  ['Jan Maria Pan', 'Jan', 'Maria Pan'], ['JAN MARIA PAN', 'Jan', 'Maria Pan'], ['Jan Maria Piotr Pan', 'Jan', 'Maria Piotr Pan'], ['Anna-Maria Lek', 'Anna-Maria', 'Lek'],
  ['Jan Maria Dr', 'Jan', 'Maria Dr'], ['Anna Maria Mgr', 'Anna', 'Maria Mgr'], ['Anna Maria Inż', 'Anna', 'Maria Inż'], ['Brajan Dżesika Pan', 'Brajan', 'Dżesika Pan'],
  ['Jan Brajan Lek', 'Jan', 'Brajan Lek'], ['Brajan Maria Pan', 'Brajan', 'Maria Pan'], ['Jan M. Pan', 'Jan', 'Pan'], ['Jan Maria Pan-Nowak', 'Jan', 'Maria Pan-Nowak'],
]) {
  test(`nazwisko, które jest też tytułem, znika po kilku imionach: ${name}`, () => {
    for (const text of [`${name}\njan.pan@example.com`, name, `${name}\n600 700 800`, `Imię i nazwisko: ${name}`, `Nazywam się ${name} i szukam pracy`, `Dane osobowe: ${name}`]) {
      const saved = extract(`${text}\nDoświadczenie: SQL`);
      if (name !== name.toUpperCase()) assert.deepEqual([saved.first_name, saved.last_name], [first, last], text);
      assert.doesNotMatch(saved.redacted_text.replaceAll('[DANE OSOBOWE]', ''), word(name), text);
      assert.match(saved.redacted_text, /Doświadczenie: SQL/);
    }
  });
}
test('osobne pola: nazwisko, które jest też tytułem', () => {
  const saved = extract('Imię: Jan Maria\nNazwisko: Pan\nDoświadczenie: SQL');
  assert.deepEqual([saved.first_name, saved.last_name], ['Jan Maria', 'Pan']);
  assert.equal(saved.redacted_text, 'Imię: [DANE OSOBOWE]\nNazwisko: [DANE OSOBOWE]\nDoświadczenie: SQL');
});
for (const text of [
  'Jan Maria\nPan', 'JAN MARIA\nPAN\n600 700 800', 'Pan\nJan Maria', 'Nazwisko i imię: Pan Jan Maria', 'Nazwisko i imię: Pan Brajan Dżesika', 'Pan Jan Maria', 'Brajan\nPan',
  // Nie wiadomo, czy to nazwisko, czy tytuł.
  'Jan Brajan Mgr', 'Brajan Dżesika Dr', 'BRAJAN DŻESIKA MBA', 'Jan Paul MBA\njan.mba@example.com', 'nazywam się brajan dżesika pan i szukam pracy',
]) {
  test(`nazwisko albo tytuł, plik jest zatrzymany: ${JSON.stringify(text)}`, () => assert.throws(() => extract(`${text}\nDoświadczenie: SQL`), held));
}
for (const [text, kept] of [
  ['Jan Kowalski MBA', 'MBA'], ['Jan Zając MBA', 'MBA'], ['Jan Zając PhD', 'PhD'], ['Jan Kowalski mgr inż.', 'mgr inż.'], ['JAN KOWALSKI MGR INŻ.', 'MGR INŻ.'], ['Anna Nowak, lek. med.', 'lek. med.'],
  ['Anna Kowalska Lek. med.', 'Lek. med.'], ['Pan Jan Zając', 'Pan'], ['dr inż. Jan Zając', 'dr inż.'], ['mgr-inż. Jan Zając', 'mgr-inż.'], ['Jan Zając, Dr', 'Dr'], ['Jan Zając\nMgr ekonomii', 'Mgr ekonomii'],
  ['dr Jan Zając\ndr.zajac@example.com', 'dr'],
]) {
  test(`tytuł obok nazwiska zostaje w CV: ${JSON.stringify(text)}`, () => {
    const saved = extract(`${text}\nDoświadczenie: SQL`);
    assert.match(identity(saved), /^(?:Jan (?:Kowalski|Zając)|Anna (?:Nowak|Kowalska))$/);
    assert.ok(saved.redacted_text.includes(kept));
    assert.doesNotMatch(saved.redacted_text, /Jan|Kowalsk|Zając|Anna|Nowak/i);
  });
}

// Znaczniki wstawia nasz redaktor: nie są nazwiskiem i nie wolno ich zmieniać kolejną zamianą.
const own = /\[DANE OSOBOWE\]|\[E-MAIL\]|\[LINK\]|\[TELEFON \/ IDENTYFIKATOR\]/g;
for (const name of ['Dane Johnson', 'DANE JOHNSON', 'Osobowe Johnson', 'Anna Osobowe', 'Link Johnson', 'Anna Identyfikator']) {
  test(`osoba z referencji o imieniu jak w znaczniku nie zatrzymuje CV: ${name}`, () => {
    const saved = extract(`Jan Kowalski\njan.kowalski@example.com\n600 700 800 www.example.com\nReferencje\nImię i nazwisko: ${name}\nDoświadczenie: SQL`);
    assert.equal(identity(saved), 'Jan Kowalski');
    assert.equal(saved.redacted_text, '[DANE OSOBOWE] [DANE OSOBOWE]\n[E-MAIL]\n[TELEFON / IDENTYFIKATOR] [LINK]\nReferencje\nImię i nazwisko: [DANE OSOBOWE] [DANE OSOBOWE]\nDoświadczenie: SQL');
  });
}
test('kandydat o imieniu Dane jest rozpoznany i usunięty', () => {
  for (const text of ['Imię i nazwisko: Dane Johnson\ndane.johnson@example.com', 'Imię: Dane\nNazwisko: Johnson', 'Nazywam się Dane Johnson']) {
    const saved = extract(`${text}\nDoświadczenie: SQL`);
    assert.equal(identity(saved), 'Dane Johnson');
    assert.doesNotMatch(saved.redacted_text.replace(own, ''), /Dane|Johnson/i);
  }
  for (const text of ['Dane Johnson\n600 700 800', 'Dane Johnson', 'Dane Johnson\nMagazynier']) assert.throws(() => extract(`${text}\nDoświadczenie: SQL`), held);
});
test('prawdziwa pozostałość imienia jak w znaczniku nadal zatrzymuje plik', () => {
  for (const [name, left] of [['Dane Johnson', 'Dane'], ['Anna Osobowe', 'Osobowe'], ['Anna Link', 'Link']]) {
    const cv = `Imię i nazwisko: ${name}\nDoświadczenie: SQL`;
    const leaky = (text, names) => `${cvText.suggestRedaction(text, names)}\n${left} zna SQL`;
    assert.throws(() => buildExtraction(cv, 1, false, leaky), held, left);
  }
});
test('redaktor nie zmienia własnych znaczników, a słowa z pliku usuwa', () => {
  const names = ['Dane', 'Osobowe', 'Mail', 'E-Mail', 'Link', 'Telefon', 'Identyfikator'];
  assert.equal(cvText.suggestRedaction('a@example.com www.example.com 600 700 800 Dane', names), '[E-MAIL] [LINK] [TELEFON / IDENTYFIKATOR] [DANE OSOBOWE]');
  assert.equal(cvText.suggestRedaction('Link, [LINK]\ufdd0', names), '[DANE OSOBOWE], [[DANE OSOBOWE]]');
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

test('nazwisko i imię z trzech nieznanych słów: nie wiadomo, gdzie kończy się nazwisko, więc plik czeka na człowieka', () => {
  assert.throws(() => extract('Nazwisko i imię: Qwerty Asdfgh Xymenna\nDoświadczenie: Excel, SQL'), held);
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
