// SC-016ai (issue #828): nieudany odczyt pary asesorów albo arkuszy to zdanie z ponowieniem, a nie „niedostępne w tym
// środowisku”; brak funkcji w bazie i odmowa 42501 zostają przy dotychczasowych zdaniach.
// Komponent i formularze renderowane naprawdę; dostęp i baza są atrapami. Dane fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import * as acPairs from '../lib/assessment-center-pair.ts';
import * as acSession from '../lib/assessment-center-session.ts';
import * as acExport from '../lib/assessment-center-session-export.ts';
import * as behavior from '../lib/behavior-assessment.ts';
import * as unsaved from '../lib/unsaved-changes.ts';
import * as paidScreens from '../lib/paid-package-screens.ts';
import * as polishDateTime from '../lib/polish-date-time.ts';
import * as closed from '../lib/screening-closed.ts';

const R = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/';
const UP = '../../../../../lib/';
const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const ids = { company: id('a'), recruitment: id('b'), application: id('c'), definition: id('d'), pair: id('5'),
  owner: id('1'), recruiter: id('2'), other: id('3') };

const RAW = 'SYNTETYCZNY SUROWY BŁĄD';
const SECRET = 'TAJNY-DOWOD';
const failure = code => ({ data: null, error: { code, message: RAW, details: RAW, hint: RAW } });
// 57014: przekroczony czas; pusty kod i brak kodu: błąd sieci; PT409 i 55P03: blokada wiersza.
const TEMPORARY = ['57014', '', 'XX000', 'PT409', '55P03', undefined];
const MISSING = ['PGRST202', '42883'];

const UNAVAILABLE = '<p>Arkusze dwóch asesorów są niedostępne w tym środowisku.</p>';
const UNREAD = '<p>Nie udało się wczytać arkuszy.</p>';
const url = `/dashboard/${ids.company}/recruitments/${ids.recruitment}/applications/${ids.application}/exercises/${ids.definition}`;
const RETRY = `<p role="alert">Nie udało się wczytać arkuszy asesorów. <a href="${url}">Spróbuj ponownie</a></p>`;
const WAITING = '<p>Porównanie będzie dostępne po oddaniu obu arkuszy.</p>';

const definition = { kind: 'assessment_center', title: 'Rozmowa', instructions: 'Pomóż klientowi', expectedOutput: 'Rozwiązanie',
  durationMinutes: 20, criteria: [{ competency: 'Komunikacja', below: 'Przerywa', meets: 'Słucha', above: 'Podsumowuje' }] };
const sheet = authorId => ({ authorId, submittedAt: '2026-11-06T11:00:00Z',
  observations: [{ criterionIndex: 0, rating: 'meets', evidence: `${SECRET} pytanie otwarte.`, context: 'Rozmowa z klientem.' }] });
const pending = ownSubmitted => ({ state: 'pending', ownSubmitted });
const ready = { state: 'ready', definitionId: ids.definition, sheets: [sheet(ids.recruiter), sheet(ids.other)] };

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

let context, calls, packageState;
const form = load(R + 'paired-assessor-form.tsx', { [UP + 'behavior-assessment']: behavior, [UP + 'unsaved-changes']: unsaved });
const { PairedAssessorSheets } = load(R + 'paired-assessor-sheets.tsx', {
  [UP + 'behavior-context']: { loadBehaviorContext: async () => context },
  [UP + 'behavior-assessment']: behavior,
  [UP + 'screening-closed']: closed,
  [UP + 'assessment-center-pair']: acPairs,
  [UP + 'assessment-center-preview']: { assessmentCenterPreviewEnabled: () => true, assessmentCenterScreensMode: () => 'preview' },
  [UP + 'assessment-center-package']: { AC_PACKAGE_MISSING_TEXT: acSession.AC_PACKAGE_MISSING_TEXT,
    loadAcPackageState: async () => { calls.push('package'); return packageState; } },
  [UP + 'paid-package-screens']: paidScreens,
  [UP + 'assessment-center-session-export']: acExport,
  [UP + 'polish-date-time']: polishDateTime,
  './paired-assessor-actions': { assignAssessmentCenterPair: () => {}, submitAssessmentCenterSheet: () => {} },
  './paired-assessor-form': form,
});

/** find, read: odpowiedź ac_find_pair i ac_read_pair. */
async function render({ user = ids.recruiter, status = 'open', pack = 'active',
  find = { data: ids.pair, error: null }, read = { data: pending(false), error: null } } = {}) {
  calls = [];
  packageState = pack;
  const team = [[ids.owner, 'owner'], [ids.recruiter, 'recruiter'], [ids.other, 'recruiter']]
    .map(([user_id, role], i) => ({ user_id, role, created_at: `2026-01-0${i + 1}` }));
  const client = {
    from(table) {
      calls.push(table);
      const query = { then: (resolve, reject) => Promise.resolve({ data: team, error: null }).then(resolve, reject) };
      for (const step of ['select', 'eq']) query[step] = () => query;
      return query;
    },
    async rpc(name) {
      calls.push(name);
      if (name === 'ac_find_pair') return find;
      if (name === 'ac_read_pair') return read;
      if (name === 'ac_assessor_display_names') return { data: [], error: null };
      throw new Error(`nieoczekiwane RPC: ${name}`);
    },
  };
  context = { client, canEdit: true, user: { id: user }, company: { id: ids.company, owner_id: ids.owner },
    application: { status: 'new' }, recruitment: { status }, position: { status: 'active' } };
  const element = await PairedAssessorSheets({ route: { companyId: ids.company, recruitmentId: ids.recruitment,
    applicationId: ids.application, definitionId: ids.definition }, definition });
  return renderToStaticMarkup(element ?? null).replace(/<!-- -->/g, '');
}
const none = { data: null, error: null };

// Porównanie całego HTML: poza zdaniem nie ma formularza, surowego błędu ani niczego o drugim arkuszu.
for (const [who, user] of [['właściciel', ids.owner], ['asesor', ids.recruiter]]) {
  test(`${who}: nieudany odczyt pary: zdanie z ponowieniem, nie „niedostępne w tym środowisku”`, async () => {
    // ac_find_pair nie zgłasza odmowy (brak dostępu = pusta odpowiedź), więc 42501 też jest tu nieudanym odczytem.
    for (const code of [...TEMPORARY, '42501']) {
      assert.equal(await render({ user, find: failure(code) }), RETRY, `kod ${code}`);
      assert.deepEqual(calls, ['ac_find_pair']);
    }
  });

  test(`${who}: nieudany odczyt arkuszy: to samo zdanie z ponowieniem`, async () => {
    for (const code of TEMPORARY) {
      // Dane obok błędu też nie mogą trafić na ekran.
      for (const data of [null, pending(true), ready]) {
        assert.equal(await render({ user, read: { ...failure(code), data } }), RETRY, `kod ${code}`);
        assert.deepEqual(calls, ['ac_find_pair', 'ac_read_pair']);
      }
    }
  });

  test(`${who}: brak funkcji w bazie i odmowa odczytu arkuszy: dotychczasowe zdania, bez ponowienia`, async () => {
    for (const code of MISSING) assert.equal(await render({ user, find: failure(code) }), UNAVAILABLE, code);
    for (const code of [...MISSING, '42501']) assert.equal(await render({ user, read: failure(code) }), UNREAD, code);
  });
}

test('nieudany odczyt w zamkniętym procesie: zdanie z ponowieniem, bez powodu zamknięcia', async () => {
  assert.equal(await render({ status: 'closed', find: failure('57014') }), RETRY);
  assert.equal(await render({ status: 'closed', read: failure('57014') }), RETRY);
});

test('brak pary: właściciel widzi formularz przypisania, rekruter nic', async () => {
  const html = await render({ user: ids.owner, find: none });
  assert.ok(html.includes('Przypisz dwie osoby') && !html.includes('role="alert"'), html);
  assert.equal(await render({ find: none }), '');
});

test('brak pary: zamknięty proces i brak pakietu jak dotąd', async () => {
  const closedHtml = await render({ user: ids.owner, find: none, status: 'closed' });
  assert.ok(closedHtml.includes('Nie można teraz przypisać asesorów.') && !closedHtml.includes('<form'), closedHtml);
  const packHtml = await render({ user: ids.owner, find: none, pack: 'missing' });
  assert.ok(packHtml.includes(acSession.AC_PACKAGE_MISSING_TEXT) && !packHtml.includes('<form'), packHtml);
});

test('udany odczyt: formularz arkusza, oczekiwanie i porównanie jak dotąd', async () => {
  const own = await render();
  assert.ok(own.includes('Twój niezależny arkusz') && !own.includes('role="alert"'), own);
  assert.equal(await render({ read: { data: pending(true), error: null } }), WAITING);
  assert.equal(await render({ user: ids.owner, read: { data: pending(null), error: null } }), WAITING);
  const both = await render({ read: { data: ready, error: null } });
  assert.ok(both.includes('Porównanie dwóch arkuszy') && both.split(SECRET).length === 3, both);
  assert.ok(!both.includes('Spróbuj ponownie') && !both.includes('<form'), both);
});
