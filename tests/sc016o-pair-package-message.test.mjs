// ROADMAP R3 SC-016o — strona „Niezależne arkusze asesorów” bez pakietu ASSESSMENT CENTER
// pokazuje komunikat zamiast formularza przypisania (statyczny test źródła; dane fikcyjne).
// SC-016w (issue #725): asesorzy z nazwy w formularzu przypisania i w porównaniu arkuszy. Komponent
// renderowany naprawdę; moduły sesji, pakietu i bazy to prawdziwe moduły lub atrapy wskazane wprost.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as acPairs from '../lib/assessment-center-pair.ts';
import * as acSession from '../lib/assessment-center-session.ts';
import * as acExport from '../lib/assessment-center-session-export.ts';
import * as behavior from '../lib/behavior-assessment.ts';
import * as paidScreens from '../lib/paid-package-screens.ts';
import * as exerciseDefinition from '../lib/exercise-definition.ts';
import * as polishDateTime from '../lib/polish-date-time.ts';
import * as screeningClosed from '../lib/screening-closed.ts';

const source = readFileSync(
  new URL('../app/dashboard/[companyId]/recruitments/[recruitmentId]/paired-assessor-sheets.tsx', import.meta.url),
  'utf8',
);

// Gałąź „brak pary”: od `if (!pair.data) {` do końca bloku z formularzem przypisania.
const branchStart = source.indexOf('if (!pair.data) {');
const branchEnd = source.indexOf('const result = await client.rpc(\'ac_read_pair\'');
const branch = source.slice(branchStart, branchEnd);

test('gałąź bez pary sprawdza pakiet ASSESSMENT CENTER po kontroli dostępu', () => {
  assert.ok(branchStart >= 0 && branchEnd > branchStart, 'nie znaleziono gałęzi bez pary');
  const accessCheck = branch.indexOf('if (company.owner_id !== user.id) return null;');
  const processCheck = branch.indexOf('if (!processOpen) return closedNotice(');
  const packageRead = branch.indexOf('screen.state ?? await loadAcPackageState(client, company.id)');
  assert.ok(accessCheck >= 0 && processCheck > accessCheck, 'powód zamknięcia tylko dla właściciela, po kontroli dostępu');
  assert.ok(packageRead > processCheck, 'odczyt pakietu musi być po kontroli dostępu i stanu procesu');
});

test('przy braku pakietu renderuje AC_PACKAGE_MISSING_TEXT ze role="status" przed formularzem', () => {
  const missingBranch = branch.indexOf("acState === 'missing'");
  const messageAt = branch.indexOf('<p role="status">{AC_PACKAGE_MISSING_TEXT}</p>');
  const formAt = branch.indexOf('<PairedAssessorAssignmentForm');
  assert.ok(missingBranch >= 0, 'brak warunku acState === \'missing\'');
  assert.ok(messageAt > missingBranch, 'komunikat musi być w gałęzi „missing”');
  assert.ok(formAt > messageAt, 'formularz musi być renderowany dopiero po komunikacie');
  assert.match(branch, /<section><h2>Niezależne arkusze asesorów<\/h2><p role="status">\{AC_PACKAGE_MISSING_TEXT\}<\/p><\/section>/);
});

test('dla stanu innego niż „missing” formularz nadal jest renderowany (baza pozostaje ostateczną bramką)', () => {
  const missingBranch = branch.indexOf("if (acState === 'missing')");
  const teamLoad = branch.indexOf('loadAcTeam(client, company.id)');
  const formAt = branch.indexOf('<PairedAssessorAssignmentForm');
  assert.ok(missingBranch >= 0 && teamLoad > missingBranch, 'po warunku „missing” ma działać dotychczasowa ścieżka');
  assert.ok(formAt > teamLoad, 'formularz przypisania zostaje w gałęzi dla pozostałych stanów');
  assert.match(branch, /assignAssessmentCenterPair\.bind\(null, route\)/);
});

test('SC-016w: nazwy asesorów czytane razem z zespołem, a w porównaniu dopiero po warunku „ready”', () => {
  const loadPair = 'Promise.all([\n      loadAcTeam(client, company.id), loadAcAssessorNames(client, company.id, route.recruitmentId),\n    ])';
  const assignment = source.indexOf(loadPair);
  const readyAt = source.indexOf("if (report.state === 'ready')");
  const comparison = source.indexOf(loadPair, readyAt);
  assert.ok(assignment > 0 && assignment < readyAt, 'formularz przypisania: nazwy razem z zespołem w gałęzi bez pary');
  assert.ok(comparison > readyAt, 'porównanie: nazwy dopiero w gałęzi „ready”');
  assert.equal(source.split(loadPair).length - 1, 2, 'nazwy są czytane wyłącznie w tych dwóch miejscach');
});

// --- Renderowanie prawdziwego komponentu (SC-016w, issue #725). Dane fikcyjne. ---

const R = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/';
const up = '../../../../../lib/';
const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const ids = { company: id('a'), recruitment: id('b'), application: id('c'), definition: id('d'), owner: id('1'),
  recruiter: id('2'), recruiter2: id('3'), gone: id('4') };
const uuidText = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const AUTHORS_TEXT = { ewa: 'Ewa Testowa', piotr: 'Piotr Próbny' };

const definition = { kind: 'assessment_center', title: 'Rozmowa', instructions: 'Pomóż klientowi', expectedOutput: 'Rozwiązanie',
  durationMinutes: 20, criteria: [{ competency: 'Komunikacja', below: 'Przerywa', meets: 'Słucha', above: 'Podsumowuje' }] };
const observation = { criterionIndex: 0, rating: 'meets', evidence: 'Zadał pytanie otwarte.', context: 'Rozmowa z klientem.' };
const sheet = (authorId, submittedAt) => ({ authorId, submittedAt, observations: [observation] });
const readyPair = (first, second) => ({ state: 'ready', definitionId: ids.definition,
  sheets: [sheet(first, '2026-11-06T11:00:00Z'), sheet(second, '2026-11-06T12:00:00Z')] });

const team = { data: [{ user_id: ids.owner, role: 'owner', created_at: '2025-12-01' },
  { user_id: ids.recruiter, role: 'recruiter', created_at: '2026-01-01' },
  { user_id: ids.recruiter2, role: 'recruiter', created_at: '2026-01-02' }], error: null };
const namesOk = { data: [{ user_id: ids.recruiter, display_name: AUTHORS_TEXT.ewa },
  { user_id: ids.recruiter2, display_name: AUTHORS_TEXT.piotr }], error: null };
const namesDenied = { data: null, error: { code: '42501', message: 'ac_assessor_names_forbidden' } };
const noPair = { data: null, error: null };
const pairFound = { data: id('5'), error: null };

// Atrapa klienta: tabela zespołu i RPC; każde wywołanie trafia do `calls`, żeby sprawdzić, czego nie czytano.
function fakeClient({ pair, read, teamRows, names }, calls) {
  return {
    from(table) {
      calls.push(table);
      const result = table === 'company_members' ? teamRows : { data: null, error: { code: 'XX000' } };
      const query = { then: (resolve, reject) => Promise.resolve(result).then(resolve, reject) };
      for (const step of ['select', 'eq']) query[step] = () => query;
      return query;
    },
    async rpc(name) {
      calls.push(name);
      if (name === 'ac_find_pair') return pair;
      if (name === 'ac_read_pair') return read;
      if (name === 'ac_assessor_display_names') return names;
      throw new Error(`nieoczekiwane RPC: ${name}`);
    },
  };
}

// Ładuje plik .tsx z atrapami importów (ta sama technika co tests/sc016v-history-author-date.test.mjs).
function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.paths = Module._nodeModulePaths(fileURLToPath(new URL('../', import.meta.url)));
  mod.require = name => (Object.hasOwn(mocks, name) ? mocks[name] : req(name));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, absolute);
  return mod.exports;
}

async function render({ pair = noPair, read = { data: null, error: null }, names = namesOk, packageState = 'active', user = ids.owner }) {
  const calls = [];
  const context = { client: fakeClient({ pair, read, teamRows: team, names }, calls), user: { id: user },
    company: { id: ids.company, owner_id: ids.owner }, canEdit: true,
    application: { status: 'new' }, recruitment: { status: 'open' }, position: { status: 'active' } };
  const form = load(R + 'paired-assessor-form.tsx', { [up + 'behavior-assessment']: behavior, [up + 'unsaved-changes']: { useUnsavedChangesWarning() {} } });
  const sheets = load(R + 'paired-assessor-sheets.tsx', {
    [up + 'behavior-context']: { loadBehaviorContext: async () => context },
    [up + 'assessment-center-preview']: { assessmentCenterPreviewEnabled: () => true, assessmentCenterScreensMode: () => 'preview' },
    [up + 'assessment-center-package']: { AC_PACKAGE_MISSING_TEXT: acSession.AC_PACKAGE_MISSING_TEXT,
      loadAcPackageState: async () => { calls.push('package'); return packageState; } },
    [up + 'paid-package-screens']: paidScreens,
    [up + 'assessment-center-pair']: acPairs,
    [up + 'behavior-assessment']: behavior,
    [up + 'screening-closed']: screeningClosed,
    [up + 'exercise-definition']: exerciseDefinition,
    [up + 'polish-date-time']: polishDateTime,
    [up + 'assessment-center-session-export']: acExport,
    './paired-assessor-actions': { assignAssessmentCenterPair: () => {}, submitAssessmentCenterSheet: () => {} },
    './paired-assessor-form': form,
  });
  const element = await sheets.PairedAssessorSheets({
    route: { companyId: ids.company, recruitmentId: ids.recruitment, applicationId: ids.application, definitionId: ids.definition },
    definition,
  });
  return { html: renderToStaticMarkup(element ?? null).replace(/<!-- -->/g, ''), calls };
}

// Widoczny tekst bez atrybutów (wartości <option value> to identyfikatory i są dozwolone).
const visible = html => html.replace(/<[^>]*>/g, ' ');
function noRawIds(html) {
  assert.doesNotMatch(visible(html), uuidText, 'identyfikator konta jako widoczny tekst');
  for (const raw of Object.values(ids)) assert.ok(!visible(html).includes(raw), `surowy identyfikator na ekranie: ${raw}`);
}
const options = html => [...html.matchAll(/<option value="([^"]*)"[^>]*>([^<]*)<\/option>/g)].map(([, value, label]) => ({ value, label }));

test('SC-016w: formularz przypisania pokazuje nazwy asesorów (właściciel jako „Ty”), bez identyfikatorów', async () => {
  const { html, calls } = await render({ pair: noPair, names: namesOk });
  const labels = options(html).map(option => option.label);
  const row = ['Ty', AUTHORS_TEXT.ewa, AUTHORS_TEXT.piotr];
  assert.deepEqual(labels, [...row, ...row], html);
  assert.ok(calls.includes('ac_assessor_display_names') && calls.includes('company_members'));
  assert.ok(options(html).some(option => option.value === ids.recruiter), 'wartość opcji zostaje identyfikatorem');
  noRawIds(html);
});

test('SC-016w: nazwy odmówione przez bazę → w formularzu przypisania dalej „Członek zespołu N”', async () => {
  const { html } = await render({ pair: noPair, names: namesDenied });
  const row = ['Ty', 'Członek zespołu 1', 'Członek zespołu 2'];
  assert.deepEqual(options(html).map(option => option.label), [...row, ...row], html);
  assert.ok(!html.includes(AUTHORS_TEXT.ewa));
  noRawIds(html);
});

test('SC-016w: porównanie dwóch oddanych arkuszy pokazuje nazwy asesorów', async () => {
  const { html, calls } = await render({ pair: pairFound, read: { data: readyPair(ids.recruiter, ids.recruiter2), error: null }, names: namesOk });
  assert.ok(html.includes('Porównanie dwóch arkuszy'), html);
  assert.ok(html.includes(`Asesor 1 · ${AUTHORS_TEXT.ewa}`) && html.includes(`Asesor 2 · ${AUTHORS_TEXT.piotr}`), html);
  assert.ok(calls.includes('ac_assessor_display_names'));
  noRawIds(html);
});

test('SC-016w: porównanie z odmówionymi nazwami → „Członek zespołu N” w obu arkuszach', async () => {
  const { html } = await render({ pair: pairFound, read: { data: readyPair(ids.recruiter, ids.recruiter2), error: null }, names: namesDenied });
  assert.ok(html.includes('Asesor 1 · Członek zespołu 1') && html.includes('Asesor 2 · Członek zespołu 2'), html);
  noRawIds(html);
});

test('SC-016w: osoba, która nie jest już w zespole, → „Osoba spoza obecnego zespołu”', async () => {
  const { html } = await render({ pair: pairFound, read: { data: readyPair(ids.recruiter, ids.gone), error: null }, names: namesOk });
  assert.ok(html.includes('Asesor 1 · ' + AUTHORS_TEXT.ewa) && html.includes('Asesor 2 · Osoba spoza obecnego zespołu'), html);
  noRawIds(html);
});

for (const ownSubmitted of [false, true]) {
  test(`SC-016w: arkusze niedoręczone (ownSubmitted=${ownSubmitted}) → bez porównania, bez odczytu nazw i zespołu`, async () => {
    const { html, calls } = await render({ pair: pairFound, read: { data: { state: 'pending', ownSubmitted }, error: null } });
    assert.ok(!html.includes('Porównanie dwóch arkuszy'), html);
    assert.ok(!calls.includes('ac_assessor_display_names') && !calls.includes('company_members'), calls.join(','));
    assert.ok(html.includes(ownSubmitted ? 'Porównanie będzie dostępne po oddaniu obu arkuszy.' : 'Niezależna ocena'), html);
    noRawIds(html);
  });
}

// SC-016x (issue #730): „Oddano” w porównaniu pokazuje polską datę z dopiskiem zimą i latem; atrybut dateTime zostaje surowy.
test('SC-016x: „Oddano” pokazuje czas polski zimą (UTC+1) i latem (UTC+2), a dateTime zostaje surowy', async () => {
  const winter = '2026-11-06T11:00:00Z', summer = '2026-07-06T11:00:00Z';
  const pair = { state: 'ready', definitionId: ids.definition, sheets: [sheet(ids.recruiter, winter), sheet(ids.recruiter2, summer)] };
  const { html } = await render({ pair: pairFound, read: { data: pair, error: null }, names: namesOk });
  assert.ok(html.includes('Porównanie dwóch arkuszy'), html);
  assert.ok(html.includes('6 listopada 2026 12:00 (czasu polskiego)'), html);
  assert.ok(html.includes('6 lipca 2026 13:00 (czasu polskiego)'), html);
  assert.ok(html.includes(`<time dateTime="${winter}">`) && html.includes(`<time dateTime="${summer}">`), html);
  noRawIds(html);
});

test('SC-016w: brak pakietu → komunikat przed formularzem, bez odczytu zespołu i nazw', async () => {
  const { html, calls } = await render({ pair: noPair, packageState: 'missing' });
  assert.ok(html.includes(acSession.AC_PACKAGE_MISSING_TEXT), html);
  assert.ok(!calls.includes('company_members') && !calls.includes('ac_assessor_display_names'), calls.join(','));
  assert.ok(!html.includes('Przypisz dwie osoby'));
});
