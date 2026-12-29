// ROADMAP R2 SC-015aa (issue #1130): decyzja człowieka i przesunięcie kandydata nie zastępują po cichu nowszych z innego okna.
// Akcje, formularze i strona wykonywane naprawdę; prawdziwy klient Supabase z atrapą fetch. Role, inna firma i prawdziwa
// historia: tests/sc015aa-decision-stage-conflict-database.test.mjs. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import * as React from 'react';
import TestRenderer from 'react-test-renderer';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as applicationWithdrawal from '../lib/application-withdrawal.ts';
import * as assessmentFields from '../lib/assessment-fields.ts';
import * as interviewDecision from '../lib/interview-decision.ts';
import * as writeResult from '../lib/write-result.ts';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const company = id('a'), recruitment = id('b'), application = id('c'), me = id('5'), other = id('6');
const [A, B, C] = [id('1'), id('2'), id('3')];
const RAW = 'synthetic raw database message';
const DIR = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/', lib = '../../../../../lib/';
const PATH = `/dashboard/${company}/recruitments/${recruitment}/applications/${application}/assessments`;
const navigation = createRequire(import.meta.url)('next/navigation');
const R1 = 'Pierwsze uzasadnienie decyzji.', R2 = 'Moje nowe uzasadnienie.', R3 = 'Uzasadnienie innej osoby.';

const TEMPORARY = 'Nie zapisano zmian z powodu chwilowego błędu. Spróbuj ponownie.';
const GONE = 'Nie znaleziono zgłoszenia w tej rekrutacji. Nic nie zapisano.';
const RETRY = 'Ta ponowna próba została odrzucona i nic nie zapisała.';

// Oba formularze: `opened` to to, co pokazywała strona; `row` i `event` budują odpowiedzi bazy.
const forms = {
  stage: {
    component: 'CandidateStageForm', action: 'moveCandidateStage', rpc: 'move_application_stage', events: 'application_stage_events',
    columns: 'current_stage_id', eventColumns: 'id,to_stage_id,actor_id',
    opened: { stageId: A, eventId: 'e1' }, sent: { stageId: B }, args: { target_stage: B }, unknown: writeResult.unknownMove, check: writeResult.checkMove,
    before: { value: A }, mine: { value: B }, theirs: { value: C },
    row: ({ value }) => ({ current_stage_id: value }), version: (eventId, { value }) => ({ stageId: value, eventId }), event: (eventId, { value }, actor) => ({ id: eventId, to_stage_id: value, actor_id: actor }),
    conflict: (own, tail) => `${own ? 'Po otwarciu tej strony etap kandydata zmieniono z Twojego konta.' : 'Etap kandydata zmienił się po otwarciu tej strony.'} ${tail} Twój wybór pozostał w formularzu. Otwórz tę stronę w nowej karcie, porównaj „Aktualny etap” ze swoim wyborem i w nowej karcie przesuń kandydata, jeśli nadal trzeba.`,
    notSaved: 'Kandydat nie został przesunięty.',
  },
  decision: {
    component: 'HumanDecisionForm', action: 'saveHumanDecision', rpc: 'set_application_human_decision', events: 'application_decision_events',
    columns: 'human_decision,human_decision_reason', eventColumns: 'id,new_decision,reason,actor_id',
    opened: { decision: 'on_hold', reason: R1, eventId: 'e1' }, sent: { decision: 'next_stage', reason: ` ${R2}\n` },
    args: { requested_decision: 'next_stage', justification: R2 }, unknown: writeResult.unknownDecision, check: writeResult.checkDecision,
    before: { value: 'on_hold', reason: R1 }, mine: { value: 'next_stage', reason: R2 }, theirs: { value: 'closed', reason: R3 },
    row: ({ value, reason }) => ({ human_decision: value, human_decision_reason: reason }),
    version: (eventId, { value, reason }) => ({ decision: value, reason, eventId }),
    event: (eventId, { value, reason }, actor) => ({ id: eventId, new_decision: value, reason, actor_id: actor }),
    conflict: (own, tail) => `${own ? 'Po otwarciu tej strony zapisano już decyzję z Twojego konta.' : 'Decyzja o tym kandydacie zmieniła się po otwarciu tej strony.'} ${tail} Wybór i uzasadnienie pozostały w formularzu. Otwórz tę stronę w nowej karcie, porównaj aktualną decyzję i „Historia decyzji” ze swoim tekstem i w nowej karcie zapisz decyzję, jeśli nadal trzeba.`,
    notSaved: 'Twoja decyzja nie została zapisana.',
  },
};

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const rejected = (code, status) => json(status, { code, message: RAW, details: RAW, hint: null });
const lost = async () => { throw new TypeError(RAW); };
const formData = values => { const data = new FormData(); for (const [k, v] of Object.entries(values)) data.set(k, v); return data; };

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = name => (Object.hasOwn(mocks, name) ? mocks[name] : req(name));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText, absolute);
  return mod.exports;
}
const realAccess = load('lib/action-access.ts', { 'next/navigation': navigation });

// Akcje na prawdziwym kliencie; `reply(tabela albo funkcja, treść)` odpowiada za bazę.
function actionsOver(reply, { canEdit = true } = {}) {
  const requests = [], revalidated = [];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (target, init) => {
      const url = new URL(String(target)), name = url.pathname.replace('/rest/v1/', '').replace('rpc/', '');
      const body = init?.body ? JSON.parse(init.body) : null;
      requests.push({ name, method: init?.method ?? 'GET', query: Object.fromEntries(url.searchParams), body });
      return name === 'recruitments' ? json(200, [{ id: recruitment }])() : reply(name, body, url.searchParams);
    } },
  });
  const actions = load(DIR + 'interview-actions.ts', {
    'next/cache': { revalidatePath: path => revalidated.push(path) }, 'next/navigation': navigation,
    [lib + 'action-access']: realAccess, [lib + 'company-access']: { companyAccess: async () => ({ client, canEdit, user: { id: me } }) },
    [lib + 'interview-decision']: interviewDecision, [lib + 'step4-database']: { step4Client: value => value }, [lib + 'write-result']: writeResult,
  });
  return { actions, requests, revalidated, rpcs: () => requests.filter(r => r.method === 'POST') };
}
async function run(f, { now = f.before, event = f.event('e1', f.before, other), application: row, latest, postRead, rpc, state = {}, opened = f.opened, sent = f.sent, canEdit } = {}) {
  const db = actionsOver((name, body, query) => {
    if (name === 'applications') return (row ?? json(200, [f.row(now)]))();
    if (name === f.events && query.get('limit') === '2')
      return (postRead ?? json(200, [f.event('e2', f.mine, me), ...(event ? [event] : [])]))();
    if (name === f.events) return (latest ?? json(200, event ? [event] : []))();
    assert.equal(name, f.rpc);
    return rpc ? rpc() : new Response(null, { status: 204 });
  }, { canEdit });
  const result = await db.actions[f.action](company, recruitment, application, opened, state, formData(sent));
  return { ...db, result };
}

for (const [name, f] of Object.entries(forms)) {
  const lostState = { error: f.unknown, unknown: true };
  const later = text => `${text} Wcześniejsza próba mogła się jednak udać. ${f.check}`;
  const refused = ({ result, rpcs, revalidated }, expected) => {
    assert.deepEqual(result, expected);
    assert.deepEqual(rpcs(), []);
    assert.deepEqual(revalidated, []);
  };

  test(`${name}: bez zmian w innym oknie zapis przechodzi raz, a odczyty filtrują firmę, rekrutację i zgłoszenie`, async () => {
    for (const state of [{}, lostState]) {
      const { result, requests, rpcs, revalidated } = await run(f, { state });
      assert.deepEqual(result, { saved: true, savedVersion: f.version('e2', f.mine) });
      assert.deepEqual(rpcs().map(r => r.body), [{ target_company: company, target_recruitment: recruitment, target_application: application, ...f.args }]);
      assert.equal(requests.at(-2).name, f.rpc, 'sprawdzenie przed i potwierdzenie wersji po zapisie');
      assert.equal(requests.at(-1).name, f.events);
      assert.deepEqual(revalidated, [PATH]);
      const scope = { company_id: `eq.${company}`, recruitment_id: `eq.${recruitment}` };
      assert.deepEqual(requests.find(r => r.name === 'applications').query, { select: f.columns, ...scope, id: `eq.${application}` });
      assert.deepEqual(requests.find(r => r.name === f.events).query,
        { select: f.eventColumns, ...scope, application_id: `eq.${application}`, order: 'created_at.desc', limit: '1' });
      assert.deepEqual(requests.at(-1).query,
        { select: f.eventColumns, ...scope, application_id: `eq.${application}`, order: 'created_at.desc', limit: '2' });
    }
  });

  test(`${name}: pierwszy zapis kandydata bez historii przechodzi`, async () => {
    const empty = name === 'stage' ? { stageId: null, eventId: null } : { decision: null, reason: null, eventId: null };
    const { result, rpcs } = await run(f, { opened: empty, now: { value: null, reason: null }, event: null });
    assert.deepEqual(result, { saved: true, savedVersion: f.version('e2', f.mine) });
    assert.equal(rpcs().length, 1);
  });

  test(`${name}: zapis potwierdzony, ale wersja niepewna — nie przesuwamy formularza`, async () => {
    for (const postRead of [
      json(200, []),
      json(200, [f.event('e1', f.before, other)]),
      json(200, [f.event('e3', f.theirs, other), f.event('e2', f.mine, me)]),
      json(200, [f.event('e3', f.mine, me), f.event('e2', f.mine, me)]),
      json(200, [f.event('e2', f.theirs, me), f.event('e1', f.before, other)]),
      rejected('42501', 403),
    ]) {
      const result = await run(f, { postRead });
      assert.deepEqual(result.result, { saved: true });
      assert.equal(result.rpcs().length, 1);
      assert.deepEqual(result.revalidated, [PATH]);
    }
  });

  for (const [what, options, own] of [
    ['inna osoba zapisała coś innego', { now: f.theirs, event: f.event('e2', f.theirs, other) }, false],
    ['inna osoba zapisała dokładnie to samo', { now: f.mine, event: f.event('e2', f.mine, other) }, false],
    ['wartość wróciła do pokazywanej, ale jest nowy wpis', { event: f.event('e2', f.before, other) }, false],
    ['wartość jest nowa, a ostatni wpis ten sam', { now: f.theirs }, false],
    ['to samo konto zapisało coś innego', { now: f.theirs, event: f.event('e2', f.theirs, me) }, true],
    ['strona bez pokazanej wersji', { opened: null }, false],
  ]) test(`${name}: ${what} — nic nie zapisano, także po nieznanym wyniku`, async () => {
    refused(await run(f, options), { error: f.conflict(own, f.notSaved) });
    refused(await run(f, { ...options, state: lostState }), { error: later(f.conflict(own, RETRY)), unknown: true });
  });

  test(`${name}: ponowienie po zgubionej odpowiedzi — własny zapis to „zapisane”, bez drugiego wpisu`, async () => {
    for (const state of [lostState, {}]) {
      const { result, rpcs, revalidated } = await run(f, { state, now: f.mine, event: f.event('e2', f.mine, me) });
      assert.deepEqual(result, { saved: true, savedVersion: f.version('e2', f.mine) });
      assert.deepEqual(rpcs(), []);
      assert.deepEqual(revalidated, [PATH]);
    }
  });

  test(`${name}: własny zgubiony zapis zastąpiony później przez inną osobę to konflikt`, async () => {
    refused(await run(f, { state: lostState, now: f.theirs, event: f.event('e3', f.theirs, other) }), { error: later(f.conflict(false, RETRY)), unknown: true });
  });

  test(`${name}: nieudane sprawdzenie niczego nie zapisuje i mówi o tym`, async () => {
    // Równolegle, bo klient Supabase sam ponawia odczyt po zerwanym połączeniu i 503, z przerwami.
    const failures = [rejected('57014', 500), rejected('42501', 403), lost, async () => new Response('<html>', { status: 503 })];
    await Promise.all(failures.flatMap(failing => ['application', 'latest'].map(async key => {
      refused(await run(f, { [key]: failing }), { error: TEMPORARY });
      refused(await run(f, { [key]: failing, state: lostState }), lostState);
    })));
    refused(await run(f, { application: json(200, []) }), { error: GONE });
    refused(await run(f, { application: json(200, []), state: lostState }), { error: later(GONE), unknown: true });
  });

  test(`${name}: tylko odczyt nie dochodzi do sprawdzenia ani zapisu`, async () => {
    const run1 = await run(f, { canEdit: false });
    refused(run1, { error: 'Masz dostęp tylko do odczytu.' });
    assert.deepEqual(run1.requests, []);
  });
}

test('stage: ponowny wybór pokazywanego etapu nie cofa zmiany z innego okna', async () => {
  const f = forms.stage;
  const { result, rpcs } = await run(f, { sent: { stageId: A }, now: { value: C }, event: f.event('e2', { value: C }, other) });
  assert.deepEqual(result, { error: f.conflict(false, f.notSaved) });
  assert.deepEqual(rpcs(), []);
});

// ---- strona z formularzami nad jedną atrapą bazy, z której korzystają dwa okna
const { act } = TestRenderer;
const up = '../../../../../../../../lib/';
function world() {
  const row = { id: application, candidate_id: id('7'), status: 'in_progress', current_stage_id: A, human_decision: 'on_hold', human_decision_reason: R1 };
  const stageEvents = [{ id: 's1', from_stage_id: null, to_stage_id: A, actor_id: other, created_at: '2026-12-28T10:00:00Z' }];
  const decisionEvents = [{ id: 'd1', previous_decision: null, new_decision: 'on_hold', reason: R1, actor_id: other, created_at: '2026-12-28T10:00:00Z' }];
  const w = { row, stageEvents, decisionEvents, drop: false, writes: 0 };
  w.save = { // to samo, co robią funkcje bazy
    move_application_stage: (stage, actor) => {
      if (row.current_stage_id === stage) return;
      stageEvents.unshift({ id: `s${stageEvents.length + 1}`, from_stage_id: row.current_stage_id, to_stage_id: stage, actor_id: actor, created_at: '2026-12-28T11:00:00Z' });
      row.current_stage_id = stage;
    },
    set_application_human_decision: (decision, reason, actor) => {
      decisionEvents.unshift({ id: `d${decisionEvents.length + 1}`, previous_decision: row.human_decision, new_decision: decision, reason, actor_id: actor, created_at: '2026-12-28T11:00:00Z' });
      Object.assign(row, { human_decision: decision, human_decision_reason: reason });
    },
  };
  w.tables = { applications: [row], application_stage_events: stageEvents, application_decision_events: decisionEvents,
    recruitments: [{ id: recruitment, name: 'Nabór', position_id: id('8') }], candidates: [{ first_name: 'Anna', last_name: 'Testowa' }],
    assessment_stages: [A, B, C].map((stage, i) => ({ id: stage, name: `Etap ${i + 1}`, sequence: i + 1, description: null })),
    candidate_assessments: [], candidate_assessment_note_revisions: [] };
  w.db = actionsOver(async (name, body, query) => {
    if (!body) return json(200, w.tables[name].slice(0, Number(query.get('limit') ?? 1)))();
    w.writes++;
    if (name === 'move_application_stage') w.save[name](body.target_stage, me);
    else w.save[name](body.requested_decision, body.justification, me);
    const afterRpc = w.afterRpc;
    w.afterRpc = undefined;
    afterRpc?.();
    if (w.drop) throw new TypeError(RAW);
    return new Response(null, { status: 204 });
  });
  return w;
}

// Jedno okno: prawdziwa strona i prawdziwe formularze. `refresh` to odświeżenie danych strony przez inny formularz.
async function openWindow(t, w, callAction = call => call()) {
  const wrap = name => (...args) => callAction(() => w.db.actions[name](...args));
  const module = load(DIR + 'assessment-forms.tsx', {
    react: React, 'next/navigation': navigation, './assessment-actions': {},
    './interview-actions': { moveCandidateStage: wrap('moveCandidateStage'), saveHumanDecision: wrap('saveHumanDecision') },
    '../../../../components/submit-button': { SubmitButton: ({ children }) => React.createElement('button', { type: 'submit' }, children) },
    [lib + 'assessment-fields']: assessmentFields, [lib + 'interview-decision']: interviewDecision, [lib + 'write-result']: writeResult,
  });
  const client = { from: table => {
    const rows = structuredClone(w.tables[table]);
    const query = { select: () => query, eq: () => query, order: () => query, maybeSingle: async () => ({ data: rows[0], error: null }),
      then: (ok, no) => Promise.resolve({ data: rows, error: null }).then(ok, no) };
    return query;
  } };
  const Page = load(DIR + 'applications/[applicationId]/assessments/page.tsx', {
    'next/link': { __esModule: true, default: ({ children }) => React.createElement('a', {}, children) }, 'next/navigation': navigation,
    [up + 'company-access']: { companyAccess: async () => ({ client, company: { owner_id: me }, user: { id: me }, canEdit: true }) },
    [up + 'assessment-fields']: assessmentFields, [up + 'interview-decision']: interviewDecision, [up + 'application-withdrawal']: applicationWithdrawal,
    [up + 'step4-database']: { step4Client: value => value }, [up + 'entry-author']: { loadEntryAuthorLabels: async () => () => 'Osoba' },
    [up + 'polish-date-time']: { polishDateTime: value => value },
    '../../../assessment-forms': { ...module, AssessmentForm: () => null },
  }).default;
  const page = () => Page({ params: Promise.resolve({ companyId: company, recruitmentId: recruitment, applicationId: application }) });
  let view;
  const first = await page();
  await act(async () => { view = TestRenderer.create(first); });
  t.after(() => act(() => view.unmount()));
  const form = name => view.root.findByType(module[forms[name].component]).findByType('form');
  let prevented;
  return {
    refresh: async () => { const next = await page(); await act(async () => view.update(next)); },
    submit: async (name, values) => {
      await act(async () => { React.startTransition(() => form(name).props.action(formData(values))); });
      // React wywołuje reset pól po każdej akcji; formularz zatrzymuje go po odmowie, więc wybór i tekst zostają.
      prevented = false;
      form(name).props.onReset({ preventDefault() { prevented = true; } });
    },
    kept: () => prevented,
    message: name => form(name).findAll(n => n.type === 'p' && ['alert', 'status'].includes(n.props.role)).map(n => n.children.join('')).join(''),
    selected: name => { const select = form(name).findByType('select'); return { key: select._fiber.key, value: select.props.defaultValue }; },
  };
}

for (const [name, f] of Object.entries(forms)) {
  const second = name === 'stage' ? { stageId: C } : { decision: 'closed', reason: 'Kolejna decyzja tej samej osoby.' };
  const byOther = w => name === 'stage' ? w.save[f.rpc](C, other) : w.save[f.rpc]('closed', R3, other);
  const events = w => w.tables[f.events];

  test(`strona, ${name}: starsze okno nie zastępuje nowszego zapisu, także po odświeżeniu danych strony i ponowieniu`, async t => {
    const w = world(), old = await openWindow(t, w);
    byOther(w);
    const before = structuredClone(w.row);
    await old.submit(name, f.sent);
    assert.equal(old.message(name), f.conflict(false, f.notSaved));
    assert.equal(old.kept(), true);
    const shown = old.selected(name);
    await old.refresh(); // np. autozapis notatki na tej samej stronie
    assert.deepEqual(old.selected(name), shown, 'pole wyboru nie zaczyna od nowa');
    await old.submit(name, f.sent);
    assert.equal(old.message(name), f.conflict(false, f.notSaved));
    assert.deepEqual(w.row, before);
    assert.equal(w.writes, 0);
    // Strona otwarta na nowo pokazuje aktualny stan, więc świadomy zapis przechodzi.
    const fresh = await openWindow(t, w);
    await fresh.submit(name, f.sent);
    assert.equal(fresh.message(name), 'Zapisano.');
    assert.equal(w.writes, 1);
  });

  test(`strona, ${name}: po udanym zapisie i odświeżeniu kolejny zapis tej samej osoby przechodzi, a później obca zmiana znów zatrzymuje`, async t => {
    const w = world(), view = await openWindow(t, w);
    await view.submit(name, f.sent);
    assert.equal(view.message(name), 'Zapisano.');
    assert.equal(view.kept(), false);
    await view.refresh();
    if (name === 'stage') assert.equal(view.selected(name).value, B);
    await view.submit(name, second);
    assert.equal(view.message(name), 'Zapisano.');
    await view.refresh();
    assert.equal(w.writes, 2);
    assert.equal(events(w).length, 3);
    if (name === 'stage') w.save[f.rpc](A, other); else byOther(w);
    await view.refresh();
    await view.submit(name, f.sent);
    assert.equal(view.message(name), f.conflict(false, f.notSaved));
    assert.equal(w.writes, 2);
  });

  for (const moment of ['przed odczytem potwierdzenia', 'po odczycie potwierdzenia']) {
    test(`strona, ${name}: po własnym zapisie obcy wpis ${moment}, przed odświeżeniem, nadal wywołuje konflikt`, async t => {
      const w = world(), view = await openWindow(t, w);
      if (moment === 'przed odczytem potwierdzenia') w.afterRpc = () => byOther(w);
      await view.submit(name, f.sent);
      assert.equal(view.message(name), 'Zapisano.');
      if (moment === 'po odczycie potwierdzenia') byOther(w);
      const before = structuredClone(w.row);
      await view.refresh();
      await view.submit(name, second);
      assert.equal(view.message(name), f.conflict(false, f.notSaved));
      assert.equal(view.kept(), true);
      assert.equal(w.writes, 1);
      assert.deepEqual(w.row, before);
    });
  }

  test(`strona, ${name}: zgubiona odpowiedź bazy i ponowienie dają jeden wpis i kolejny zapis działa`, async t => {
    const w = world(), view = await openWindow(t, w);
    w.drop = true;
    await view.submit(name, f.sent);
    assert.equal(view.message(name), f.unknown);
    assert.equal(view.kept(), true);
    w.drop = false;
    await view.refresh();
    await view.submit(name, f.sent);
    assert.equal(view.message(name), 'Zapisano.');
    assert.equal(events(w).length, 2);
    await view.refresh();
    await view.submit(name, second);
    assert.equal(view.message(name), 'Zapisano.');
    assert.equal(events(w).length, 3);
  });

  test(`strona, ${name}: zerwane połączenie z serwerem to wynik nieznany, a ponowienie rozpoznaje własny zapis`, async t => {
    let cut = true;
    const w = world(), view = await openWindow(t, w, async call => { const result = await call(); if (cut) throw new TypeError('Failed to fetch'); return result; });
    await view.submit(name, f.sent);
    assert.equal(view.message(name), f.unknown);
    assert.equal(view.kept(), true);
    cut = false;
    await view.submit(name, f.sent);
    assert.equal(view.message(name), 'Zapisano.');
    assert.equal(events(w).length, 2);
  });
}

test('strona, stage: wybór tego samego etapu nie otwiera drogi późniejszej zmianie z innego okna', async t => {
  const w = world(), view = await openWindow(t, w);
  await view.submit('stage', { stageId: A });
  assert.equal(view.message('stage'), 'Zapisano.');
  w.save.move_application_stage(C, other);
  await view.refresh();
  await view.submit('stage', { stageId: B });
  assert.equal(view.message('stage'), forms.stage.conflict(false, forms.stage.notSaved));
  assert.equal(w.row.current_stage_id, C);
});

test('strona, decision: formularz niczego nie wybiera ani nie zapisuje sam', async t => {
  const w = world(), view = await openWindow(t, w);
  assert.equal(view.selected('decision').value, '');
  await view.refresh();
  await view.submit('decision', { reason: R2 });
  assert.equal(view.message('decision'), 'Wybierz decyzję ręcznie.');
  assert.equal(w.writes, 0);
});
