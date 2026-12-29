// SC-016ac (issue #791): sekcja niezależnych arkuszy asesorów podaje dokładny powód, dla którego nie można już oddać
// arkusza ani przypisać asesorów (closedProcessReason), a przy nieznanym statusie tylko neutralne zdanie, bez formularza.
// Komponent i formularze renderowane naprawdę; dostęp i baza są atrapami. Atrapa zapisuje każdy odczyt, żeby sprawdzić,
// że zamknięty proces nie czyta nic więcej. Dane fikcyjne.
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

// Statusy znane z lib/supabase/database.types.ts oraz po jednym nieznanym i pustym.
const APPLICATIONS = ['new', 'in_progress', 'rejected', 'withdrawn', 'hired'];
const RECRUITMENTS = ['draft', 'open', 'paused', 'closed'];
const POSITIONS = ['draft', 'active', 'archived'];
const UNKNOWN = ['nieznany', ''];

const APPLICATION_REASON = 'Zgłoszenie jest zakończone lub wycofane.';
const RECRUITMENT_REASON = 'Rekrutacja jest wstrzymana lub zamknięta.';
const POSITION_REASON = 'Stanowisko jest zarchiwizowane.';
const NO_SHEET = 'Nie można teraz oddać niezależnego arkusza.';
const NO_ASSIGN = 'Nie można teraz przypisać asesorów.';
const WAITING = '<p>Porównanie będzie dostępne po oddaniu obu arkuszy.</p>';
const SECRET = 'TAJNY-DOWOD';
const NAME = 'Ewa Testowa';

// Oczekiwanie zapisane niezależnie od kodu produkcyjnego: 'open', dokładny powód albo null (nieznany status).
function expected(application, recruitment, position) {
  if (!APPLICATIONS.includes(application) || !RECRUITMENTS.includes(recruitment) || !POSITIONS.includes(position)) return null;
  if (['rejected', 'withdrawn', 'hired'].includes(application)) return APPLICATION_REASON;
  if (['paused', 'closed'].includes(recruitment)) return RECRUITMENT_REASON;
  return position === 'archived' ? POSITION_REASON : 'open';
}
const notice = (reason, sentence) =>
  `<section><h2>Niezależne arkusze asesorów</h2><p role="status">${reason ? `${reason} ` : ''}${sentence}</p></section>`;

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

// `report` = odpowiedź ac_read_pair; brak = nie przypisano pary.
async function render({ statuses: [application, recruitment, position], user = ids.owner, report, canEdit = true, pack = 'active' }) {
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
      if (name === 'ac_find_pair') return { data: report ? ids.pair : null, error: null };
      if (name === 'ac_read_pair') return { data: report, error: null };
      if (name === 'ac_assessor_display_names') return { data: [{ user_id: ids.recruiter, display_name: NAME }], error: null };
      throw new Error(`nieoczekiwane RPC: ${name}`);
    },
  };
  context = { client, canEdit, user: { id: user }, company: { id: ids.company, owner_id: ids.owner },
    application: { status: application }, recruitment: { status: recruitment }, position: { status: position } };
  const element = await PairedAssessorSheets({ route: { companyId: ids.company, recruitmentId: ids.recruitment,
    applicationId: ids.application, definitionId: ids.definition }, definition });
  return renderToStaticMarkup(element ?? null).replace(/<!-- -->/g, '');
}

for (const application of [...APPLICATIONS, ...UNKNOWN]) for (const recruitment of [...RECRUITMENTS, ...UNKNOWN])
  for (const position of [...POSITIONS, ...UNKNOWN]) {
    const statuses = [application, recruitment, position];
    const reason = expected(...statuses);
    const open = reason === 'open';
    const label = `zgłoszenie „${application}”, rekrutacja „${recruitment}”, stanowisko „${position}”`;

    test(`${label}: bez pary, właściciel: ${open ? 'formularz przypisania' : 'powód zamiast pustego miejsca'}`, async () => {
      const html = await render({ statuses });
      if (open) {
        assert.ok(html.includes('Przypisz dwie osoby') && !html.includes(NO_ASSIGN), html);
      } else {
        assert.equal(html, notice(reason, NO_ASSIGN));
        assert.deepEqual(calls, ['ac_find_pair']);
      }
    });

    test(`${label}: bez pary, rekruter: nic`, async () => {
      assert.equal(await render({ statuses, user: ids.recruiter }), '');
      assert.deepEqual(calls, ['ac_find_pair']);
    });

    test(`${label}: własny arkusz nieoddany: ${open ? 'formularz' : 'powód, bez formularza'}`, async () => {
      for (const user of [ids.owner, ids.recruiter]) {
        const html = await render({ statuses, user, report: pending(false) });
        if (open) assert.ok(html.includes('Twój niezależny arkusz') && !html.includes(NO_SHEET), html);
        else assert.equal(html, notice(reason, NO_SHEET));
        assert.deepEqual(calls, ['ac_find_pair', 'ac_read_pair']);
      }
    });

    test(`${label}: własny arkusz oddany albo właściciel spoza pary: komunikat o porównaniu bez zmian`, async () => {
      assert.equal(await render({ statuses, user: ids.recruiter, report: pending(true) }), WAITING);
      assert.equal(await render({ statuses, report: pending(null) }), WAITING);
    });

    test(`${label}: oba arkusze oddane: porównanie widoczne`, async () => {
      const html = await render({ statuses, report: ready });
      assert.ok(html.includes('Porównanie dwóch arkuszy') && html.includes(`Asesor 1 · ${NAME}`), html);
      assert.equal(html.split(SECRET).length - 1, 2, html);
      assert.ok(!html.includes('<form') && !html.includes(NO_SHEET) && !html.includes(NO_ASSIGN), html);
    });
  }

test('osoba tylko do odczytu: nic, bez odczytu pary', async () => {
  assert.equal(await render({ statuses: ['hired', 'open', 'active'], canEdit: false }), '');
  assert.deepEqual(calls, []);
});

test('bez pary i bez pakietu: w otwartym procesie komunikat o pakiecie, w zamkniętym powód bez odczytu pakietu', async () => {
  const html = await render({ statuses: ['new', 'open', 'active'], pack: 'missing' });
  assert.ok(html.includes(acSession.AC_PACKAGE_MISSING_TEXT) && !html.includes('<form'), html);
  assert.equal(await render({ statuses: ['new', 'paused', 'active'], pack: 'missing' }), notice(RECRUITMENT_REASON, NO_ASSIGN));
  assert.deepEqual(calls, ['ac_find_pair']);
});
