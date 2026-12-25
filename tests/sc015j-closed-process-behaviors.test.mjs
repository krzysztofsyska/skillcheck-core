// SC-015j (issue #771): strona „Oceny z dowodami” mówi, dlaczego nowych ocen nie da się zapisać: zdanie z
// closedProcessReason. Przy nieznanym statusie (zgłoszenie, rekrutacja, stanowisko spoza enumów z
// lib/supabase/database.types.ts) pokazuje neutralne zdanie i nie renderuje formularza. Strona renderowana
// naprawdę; dostęp i zapytania do bazy są atrapami, a behavior-assessment, behavior-guide i screening-closed
// są prawdziwe. Dane fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as behavior from '../lib/behavior-assessment.ts';
import * as behaviorGuide from '../lib/behavior-guide.ts';
import * as closed from '../lib/screening-closed.ts';
import * as polishDateTime from '../lib/polish-date-time.ts';

const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const ids = { company: id('a'), recruitment: id('b'), application: id('c'), position: id('f'), candidate: id('5'), owner: id('1'), user: id('2') };
const WINTER = '2027-01-10T10:00:00+00:00';
const FILE = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/behaviors/page.tsx';
const UP = 8;

// Statusy znane z lib/supabase/database.types.ts (applications, recruitments, positions).
const APPLICATION_STATUSES = ['new', 'in_progress', 'rejected', 'withdrawn', 'hired'];
const RECRUITMENT_STATUSES = ['draft', 'open', 'paused', 'closed'];
const POSITION_STATUSES = ['draft', 'active', 'archived'];

const OLD_NOTICE = 'Nowe oceny są wyłączone ze względu na status zgłoszenia, rekrutacji lub stanowiska.';
const NEUTRAL = 'Nie można teraz zapisać nowej oceny. Historia pozostaje dostępna.';
const READ_ONLY = 'Masz dostęp tylko do odczytu ocen i ich historii.';
const FORM = 'FORMULARZ-OCENY';
const HISTORY = 'Historia ocen i wymagań — Odpowiedzialność';
const APPLICATION_REASON = 'Zgłoszenie jest zakończone lub wycofane.';
const RECRUITMENT_REASON = 'Rekrutacja jest wstrzymana lub zamknięta.';
const POSITION_REASON = 'Stanowisko jest zarchiwizowane.';
const REASONS = [APPLICATION_REASON, RECRUITMENT_REASON, POSITION_REASON];
const MODULE_OFF = 'Oceny z historią nie są jeszcze dostępne w tym środowisku. Możesz nadal korzystać z notatek etapów.';

const entry = { area_key: 'responsibility', position_id: ids.position, position_updated_at: WINTER, rating: 'meets', version: 1,
  required_level: 'Wysoki', author_id: ids.owner, created_at: WINTER, evidence: 'Dowód testowy' };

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

// Atrapa klienta: jedyna tabela odczytywana na tej stronie to ocen; error symuluje brak modułu w bazie.
function mockClient(result) {
  return {
    from() {
      const single = { data: Array.isArray(result.data) ? (result.data[0] ?? null) : result.data, error: result.error };
      const query = { maybeSingle: async () => single, then: (resolve, reject) => Promise.resolve(result).then(resolve, reject) };
      for (const step of ['select', 'eq', 'order', 'limit']) query[step] = () => query;
      return query;
    },
  };
}

const stub = text => () => createElement('span', null, text);

async function render({ role = 'editor', application = 'in_progress', recruitment = 'open', position = 'active', schemaMissing = false } = {}) {
  const result = schemaMissing ? { data: null, error: { code: '42P01', message: 'relation does not exist' } } : { data: [entry], error: null };
  const access = { client: mockClient(result), company: { id: ids.company, owner_id: ids.owner }, user: { id: ids.user }, canEdit: role === 'editor' };
  const context = { ...access, application: { status: application, candidate_id: ids.candidate },
    recruitment: { id: ids.recruitment, name: 'Rekrutacja testowa', status: recruitment, position_id: ids.position },
    candidate: { first_name: 'Anna', last_name: 'Nowak' },
    position: { id: ids.position, title: 'Planista', status: position, updated_at: WINTER, required_behaviors: ['Odpowiedzialność: Wysoki'] },
    base: '/zadania' };
  const lib = '../'.repeat(UP) + 'lib/';
  const mocks = {
    'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
    'next/navigation': { notFound() { throw new Error('notFound'); } },
    [lib + 'behavior-context']: { loadBehaviorContext: async () => context },
    [lib + 'behavior-assessment']: behavior,
    [lib + 'behavior-guide']: behaviorGuide,
    [lib + 'screening-closed']: closed,
    [lib + 'entry-author']: { loadEntryAuthorLabels: async () => () => 'Autor testowy' },
    [lib + 'polish-date-time']: polishDateTime,
    '../../../behavior-form': { BehaviorForm: stub(FORM) },
  };
  const mod = load(FILE, mocks);
  const element = await mod.default({ params: Promise.resolve({ companyId: ids.company, recruitmentId: ids.recruitment, applicationId: ids.application }) });
  return renderToStaticMarkup(element).replace(/<!-- -->/g, '');
}

const count = (html, text) => html.split(text).length - 1;
const roles = ['editor', 'viewer'];

// Każda kombinacja znanych statusów, obie role. Zamknięty proces: dokładnie jedno zdanie z powodem.
for (const role of roles) for (const application of APPLICATION_STATUSES) for (const recruitment of RECRUITMENT_STATUSES) for (const position of POSITION_STATUSES) {
  test(`${role}: zgłoszenie ${application}, rekrutacja ${recruitment}, stanowisko ${position}: powód albo otwarty proces`, async () => {
    const html = await render({ role, application, recruitment, position });
    const open = behavior.behaviorEditingOpen(application, recruitment, position);
    const reason = closed.closedProcessReason({ application: { status: application }, recruitment: { status: recruitment }, position: { status: position } });
    assert.equal(open, reason === null);
    assert.equal(count(html, OLD_NOTICE), 0, html);
    assert.equal(count(html, HISTORY), 1, html);
    assert.equal(count(html, FORM), role === 'editor' && open ? 1 : 0, html);
    assert.equal(count(html, READ_ONLY), role === 'viewer' ? 1 : 0, html);
    if (open) {
      assert.equal(count(html, NEUTRAL), 0, html);
      REASONS.forEach(text => assert.equal(count(html, text), 0, html));
    } else {
      assert.equal(count(html, `${reason} ${NEUTRAL}`), 1, html);
      REASONS.forEach(text => assert.equal(count(html, text), text === reason ? 1 : 0, html));
    }
  });
}

// Kilka zamkniętych statusów naraz: pierwszy w kolejności zgłoszenie, rekrutacja, stanowisko.
const priority = [
  { name: 'zgłoszenie zamknięte, rekrutacja zamknięta, stanowisko zarchiwizowane', application: 'rejected', recruitment: 'closed', position: 'archived', reason: APPLICATION_REASON },
  { name: 'rekrutacja wstrzymana, stanowisko zarchiwizowane', application: 'in_progress', recruitment: 'paused', position: 'archived', reason: RECRUITMENT_REASON },
  { name: 'zgłoszenie wycofane, stanowisko zarchiwizowane', application: 'withdrawn', recruitment: 'open', position: 'archived', reason: APPLICATION_REASON },
];
for (const role of roles) for (const c of priority) {
  test(`${role}: priorytet, ${c.name}: pokazany tylko pierwszy powód`, async () => {
    const html = await render({ role, application: c.application, recruitment: c.recruitment, position: c.position });
    assert.equal(count(html, `${c.reason} ${NEUTRAL}`), 1, html);
    REASONS.forEach(text => assert.equal(count(html, text), text === c.reason ? 1 : 0, html));
    assert.equal(count(html, FORM), 0, html);
  });
}

// Nieznany status któregokolwiek z trzech: zawsze neutralne zdanie, bez fałszywego powodu, bez formularza.
const unknown = [
  { name: 'nieznany status zgłoszenia', application: 'archived', recruitment: 'open', position: 'active' },
  { name: 'pusty status zgłoszenia', application: '', recruitment: 'open', position: 'active' },
  { name: 'nieznany status rekrutacji', application: 'in_progress', recruitment: 'deleted', position: 'active' },
  { name: 'nieznany status stanowiska', application: 'in_progress', recruitment: 'open', position: 'paused' },
  { name: 'nieznany status zgłoszenia i zamknięta rekrutacja', application: 'unknown', recruitment: 'paused', position: 'active' },
  { name: 'zamknięte zgłoszenie i nieznany status stanowiska', application: 'rejected', recruitment: 'open', position: 'unknown' },
  { name: 'nieznany status stanowiska i zarchiwizowane', application: 'in_progress', recruitment: 'open', position: 'unknown' },
];
for (const role of roles) for (const c of unknown) {
  test(`${role}: ${c.name}: neutralne zdanie, bez powodu i formularza`, async () => {
    const html = await render({ role, application: c.application, recruitment: c.recruitment, position: c.position });
    assert.equal(count(html, NEUTRAL), 1, html);
    REASONS.forEach(text => assert.equal(count(html, text), 0, html));
    assert.equal(count(html, FORM), 0, html);
    assert.equal(count(html, OLD_NOTICE), 0, html);
    assert.equal(count(html, HISTORY), 1, html);
    assert.equal(count(html, READ_ONLY), role === 'viewer' ? 1 : 0, html);
  });
}

// Dlaczego neutralne zdanie jest potrzebne: pomocnik podaje powód albo brak powodu, a strona nie może go użyć dla nieznanych statusów.
test('closedProcessReason: nieznany status zgłoszenia lub rekrutacji daje fałszywy powód, nieznane stanowisko daje brak powodu', () => {
  const ok = { status: 'open' };
  assert.equal(closed.closedProcessReason({ application: { status: 'archived' }, recruitment: ok, position: { status: 'active' } }), APPLICATION_REASON);
  assert.equal(closed.closedProcessReason({ application: { status: 'in_progress' }, recruitment: { status: 'deleted' }, position: { status: 'active' } }), RECRUITMENT_REASON);
  assert.equal(closed.closedProcessReason({ application: { status: 'in_progress' }, recruitment: ok, position: { status: 'paused' } }), null);
});

// Zgodność behaviorEditingOpen z closedProcessReason dla wszystkich znanych kombinacji.
test('behaviorEditingOpen zgadza się z closedProcessReason dla wszystkich znanych kombinacji', () => {
  for (const application of APPLICATION_STATUSES) for (const recruitment of RECRUITMENT_STATUSES) for (const position of POSITION_STATUSES) {
    const reason = closed.closedProcessReason({ application: { status: application }, recruitment: { status: recruitment }, position: { status: position } });
    assert.equal(behavior.behaviorEditingOpen(application, recruitment, position), reason === null, `${application}/${recruitment}/${position}`);
  }
});

// Nieznany status nigdy nie otwiera procesu, także gdy pomocnik go nie zgłasza.
test('behaviorEditingOpen zamyka proces dla każdego nieznanego statusu', () => {
  for (const value of ['archived', 'unknown', '']) {
    assert.equal(behavior.behaviorEditingOpen(value, 'open', 'active'), false);
    assert.equal(behavior.behaviorEditingOpen('in_progress', value, 'active'), false);
    assert.equal(behavior.behaviorEditingOpen('in_progress', 'open', value), false);
  }
});

// Moduł ocen niedostępny: dotychczasowy komunikat, bez zdania o procesie i bez formularza.
for (const role of roles) test(`${role}: moduł ocen niedostępny w zamkniętym procesie: tylko komunikat modułu`, async () => {
  const html = await render({ role, recruitment: 'closed', schemaMissing: true });
  assert.equal(count(html, MODULE_OFF), 1, html);
  assert.equal(count(html, NEUTRAL), 0, html);
  assert.equal(count(html, RECRUITMENT_REASON), 0, html);
  assert.equal(count(html, FORM), 0, html);
});
