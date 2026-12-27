// R1 SC-014b (issue #706): zapis wycofania kandydata z jednej rekrutacji przez akcję aplikacji.
// Natywny PostgreSQL, pełny łańcuch migracji, prawdziwe strony i akcja, dwie fikcyjne firmy.
// Podmienione są tylko Next i klient Data API, który wykonuje zapytania jako SQL pod rolą
// zalogowanej osoby (uprawnienia i RLS sprawdza baza). Test potwierdza też każde zdanie z ekranu.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { activeBoot, hash, observations, users } from './helpers/competency-active-fixture.mjs';
import { WITHDRAWAL_CONFIRMATION, finishedText, withdrawalMessages } from '../lib/application-withdrawal.ts';
import { competencySectionMessages, loadCompetencyReportSection } from '../lib/candidate-report-competency.ts';

class Redirect extends Error { constructor(to) { super(`redirect ${to}`); this.to = to; } }
class NotFound extends Error { constructor() { super('not found'); } }
const root = fileURLToPath(new URL('../', import.meta.url));
let currentClient;
let revalidated = [];
const mocks = {
  'next/link': { __esModule: true, default: ({ children, href, ...rest }) => React.createElement('a', { href, ...rest }, children) },
  'next/navigation': { notFound: () => { throw new NotFound(); }, redirect: to => { throw new Redirect(to); },
    unstable_rethrow: error => { if (error instanceof Redirect || error instanceof NotFound) throw error; } },
  'next/cache': { revalidatePath: (...args) => { revalidated.push(args); } },
};
const cache = new Map();
function appModule(path) {
  if (cache.has(path)) return cache.get(path).exports;
  const mod = new Module(path);
  mod.filename = path;
  cache.set(path, mod);
  const req = createRequire(path);
  mod.require = id => {
    if (id in mocks) return mocks[id];
    if (!id.startsWith('.')) return req(id);
    const base = resolve(dirname(path), id);
    if (base === resolve(root, 'lib/supabase/server')) return { createClient: async () => currentClient };
    const file = [base, `${base}.ts`, `${base}.tsx`].find(candidate => /\.tsx?$/.test(candidate) && existsSync(candidate));
    assert.ok(file, `nieznany import ${id} w ${path}`);
    return appModule(file);
  };
  mod._compile(ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText, path);
  return mod.exports;
}
const candidateDir = 'app/dashboard/[companyId]/candidates/[candidateId]';
const withdrawalDir = `${candidateDir}/withdrawal/[applicationId]`;

const ident = value => { assert.match(value, /^[a-z_][a-z_0-9]*$/); return `"${value}"`; };
const bind = value => (value !== null && typeof value === 'object' ? JSON.stringify(value) : value);
/** Klient Data API jako SQL pod rolą ustawioną w bazie. `calls` zapisuje, co aplikacja wysłała do funkcji. */
function dataApiClient(db, userId, { calls = [], staleStatus } = {}) {
  const table = name => {
    const filters = []; const orders = []; let fields = '*'; let page = ''; let single = false;
    async function execute() {
      const where = filters.length ? ` where ${filters.map(([key, , op], i) => `${ident(key)} ${op === 'in' ? `= any($${i + 1})` : `${op} $${i + 1}`}`).join(' and ')}` : '';
      try {
        const rows = (await db.query(`select row_to_json(r) as row from (select ${fields} from public.${ident(name)}${where}${orders.length ? ` order by ${orders.join(',')}` : ''}${page}) r`, filters.map(f => f[1]))).rows.map(r => r.row);
        // Równoległe żądanie: aplikacja odczytała zgłoszenie tuż przed cudzym zapisem.
        if (staleStatus && name === 'applications') for (const row of rows) row.status = staleStatus;
        return { data: single ? rows[0] ?? null : rows, error: null };
      } catch (error) { return { data: null, error: { code: error.code } }; }
    }
    return {
      select(value = '*') { fields = value === '*' ? '*' : value.split(',').map(item => ident(item.trim())).join(','); return this; },
      eq(key, value) { filters.push([key, value, '=']); return this; },
      gt(key, value) { filters.push([key, value, '>']); return this; },
      in(key, values) { filters.push([key, values, 'in']); return this; },
      order(key, options) { orders.push(`${ident(key)}${options?.ascending === false ? ' desc' : ''}`); return this; },
      limit(n) { page = ` limit ${Number(n)}`; return this; },
      range(from, to) { page = ` limit ${to - from + 1} offset ${Number(from)}`; return this; },
      maybeSingle() { single = true; return this; },
      then(done, failed) { return execute().then(done, failed); },
    };
  };
  return {
    auth: { async getUser() { return { data: { user: userId ? { id: userId } : null }, error: null }; } },
    from: table,
    async rpc(name, args) {
      calls.push([name, structuredClone(args)]);
      const keys = Object.keys(args);
      try {
        const sql = `select public.${ident(name)}(${keys.map((key, i) => `${ident(key)} => $${i + 1}`).join(',')}) as result`;
        return { data: (await db.query(sql, keys.map(key => bind(args[key])))).rows[0].result, error: null };
      } catch (error) { return { data: null, error: { code: error.code, details: error.detail ?? null } }; }
    },
  };
}
const code = (...codes) => error => codes.includes(error.code);
const unavailable = code('PT404', '42501');

test('SC-014b: wycofanie z jednej rekrutacji przez akcję aplikacji, role, ponowienie i skutki', async t => {
  const env = await activeBoot(t, { fullChain: true });
  const { db, h, call } = env;
  const as = async (role, options) => {
    const id = role === 'anon' ? null : users[role];
    await h.asUser(id, role === 'anon' ? 'anon' : 'authenticated');
    currentClient = dataApiClient(db, id, options);
  };
  const admin = async (sql, args = []) => { await h.asAdmin(); return (await db.query(sql, args)).rows; };
  const routeOf = f => ({ companyId: f.companyId, candidateId: f.candidate.id, applicationId: f.application.id });
  const render = async (file, params) => renderToStaticMarkup(await appModule(resolve(root, file)).default({ params: Promise.resolve(params) }));
  const candidatePage = async (role, f) => { await as(role); return render(`${candidateDir}/page.tsx`, routeOf(f)); };
  const page = async (role, f, route = routeOf(f)) => { await as(role); return render(`${withdrawalDir}/page.tsx`, route); };
  const goodForm = (key = randomUUID()) => ({ confirmation: WITHDRAWAL_CONFIRMATION, request_key: key });
  const submit = async (role, f, fields = goodForm(), { route = routeOf(f), ...options } = {}) => {
    await as(role, options);
    revalidated = [];
    const data = new FormData();
    for (const [key, value] of Object.entries(fields)) data.append(key, value);
    return appModule(resolve(root, `${withdrawalDir}/actions.ts`)).recordWithdrawal(route, {}, data);
  };
  const saved = { saved: true, message: withdrawalMessages.saved };
  const records = f => admin('select * from private.competency_test_cancellations where application_id=$1', [f.application.id]);
  const state = async f => (await admin('select status,competency_access_cancelled_at is not null as cancelled,competency_access_cancel_reason as reason from public.applications where id=$1', [f.application.id]))[0];
  const untouched = async (f, status = 'new') => {
    assert.deepEqual(await records(f), []);
    assert.deepEqual(await state(f), { status, cancelled: false, reason: null });
  };
  const noForm = html => assert.doesNotMatch(html, /<form|<input|<button/);

  // Firma A: owner, rekruter, tylko odczyt. Firma B: inny właściciel.
  const a = await env.seed();
  const b = await env.seed({ owner: users.otherOwner });
  await h.asUser(users.owner);
  for (const role of ['recruiter', 'viewer']) await h.insert('company_members', { company_id: a.companyId, user_id: users[role], role });

  for (const role of ['owner', 'recruiter']) await t.test(`${role}: zapis zatrzymuje test i daje skutki opisane na ekranie`, async () => {
    const { f, g, s, receipt } = await env.submitted({ tenant: a });
    await h.asUser(users.owner);
    await call('public.save_competency_test_review', [receipt.attemptId, 0, JSON.stringify(observations)]);
    // Dane, które mają zostać, oraz ta sama osoba w innej rekrutacji.
    const stage = await h.insert('assessment_stages', { company_id: f.companyId, recruitment_id: f.recruitment.id, name: `Rozmowa ${role}`, sequence: role === 'owner' ? 1 : 2 });
    await h.insert('candidate_assessments', { company_id: f.companyId, recruitment_id: f.recruitment.id, application_id: f.application.id, stage_id: stage.id, notes: 'Fikcyjna notatka' });
    const otherRecruitment = await h.insert('recruitments', { company_id: f.companyId, position_id: f.position.id, name: `Inna ${role}`, status: 'open' });
    const sibling = { ...f, application: await h.insert('applications', { company_id: f.companyId, recruitment_id: otherRecruitment.id, candidate_id: f.candidate.id }) };
    const kept = async () => {
      await as(role);
      const count = async (sql, args) => (await db.query(sql, args)).rows[0].n;
      return [
        await count('select count(*)::int n from public.candidate_documents where candidate_id=$1', [f.candidate.id]),
        await count("select count(*)::int n from public.screening_analysis_versions where application_id=$1 and execution_status='completed'", [f.application.id]),
        await count("select count(*)::int n from public.candidate_assessments where application_id=$1 and notes='Fikcyjna notatka'", [f.application.id]),
      ];
    };
    const exportReport = async () => {
      await as(role);
      return db.query("select public.record_candidate_report_export($1,$2,$3,'candidate_report_csv',1)", [f.companyId, f.recruitment.id, f.application.id]);
    };
    assert.deepEqual(await kept(), [1, 1, 1]);
    await exportReport();
    const messages = () => admin('select count(*)::int n from private.contact_requests');
    const messagesBefore = await messages();

    // Ekran kandydata prowadzi do osobnego kroku; samo jego otwarcie nic nie zapisuje.
    const link = `/dashboard/${f.companyId}/candidates/${f.candidate.id}/withdrawal/${f.application.id}`;
    assert.ok((await candidatePage(role, f)).includes(`href="${link}"`));
    const html = await page(role, f);
    assert.match(html, /przestanie działać/); assert.match(html, /nie będą już dostępne w aplikacji/);
    assert.match(html, /nie można cofnąć/); assert.match(html, /Nie wysyłamy kandydatowi żadnej wiadomości/);
    assert.match(html, /<input type="checkbox"[^>]*name="confirmation"/);
    assert.doesNotMatch(html, /<textarea|type="text"/, 'bez wolnego tekstu');
    await untouched(f);

    const key = randomUUID(); const calls = [];
    // Dodatkowe pola z przeglądarki (lista osób, powód) są ignorowane.
    assert.deepEqual(await submit(role, f, { ...goodForm(key), candidate_ids: b.candidate.id, reason: 'consent_withdrawn', kind: 'confirmed_subject' }, { calls }), saved);
    assert.deepEqual(calls, [['withdraw_competency_test_access', {
      scope: { kind: 'application', application_id: f.application.id, reason: 'candidate_withdrawn' }, request_key: key }]]);
    assert.deepEqual(revalidated, [[`/dashboard/${f.companyId}/candidates/${f.candidate.id}`, 'layout'], [`/dashboard/${f.companyId}/recruitments/${f.recruitment.id}`, 'layout']]);
    const [record, ...more] = await records(f);
    assert.equal(more.length, 0);
    assert.deepEqual([record.actor_id, record.scope_kind, record.reason, record.candidate_ids, record.request_key],
      [users[role], 'application', 'candidate_withdrawn', [f.candidate.id], key]);
    assert.deepEqual(await state(f), { status: 'withdrawn', cancelled: true, reason: 'candidate_withdrawn' });

    // „Link przestanie działać. Nowego linku nie da się już wydać.”
    await env.asGateway();
    await assert.rejects(call('private.exchange_candidate_competency_test_session', [g.token]), unavailable);
    await assert.rejects(call('private.status_candidate_competency_test', [hash(s.session)]), unavailable);
    await assert.rejects(env.issue({ ...f, owner: users[role] }), unavailable);
    await assert.rejects(call('public.rotate_competency_test_grant', [g.grantId, 1, randomUUID()]), unavailable);
    // „Odpowiedź i jej ocena nie będą już dostępne.”
    await as(role);
    await assert.rejects(call('public.read_competency_test_response', [receipt.attemptId]), unavailable);
    for (const table of ['competency_test_attempts', 'competency_test_review_entries']) {
      await as(role);
      await assert.rejects(db.query(`select * from public.${table}`), code('42501'));
    }
    await as(role);
    const section = await loadCompetencyReportSection(currentClient, { companyId: f.companyId, recruitmentId: f.recruitment.id, applicationId: f.application.id },
      { userId: users[role], ownerId: users.owner, canEdit: true }, true, false);
    assert.deepEqual(section, { kind: 'empty', message: competencySectionMessages.withdrawn });
    // „Nie zrobisz nowej analizy CV ani nowych ocen zadań, nie pobierzesz raportu do CSV.”
    await assert.rejects(h.start(f, { force: true }), code('55000'));
    await as(role);
    await assert.rejects(call('public.save_exercise_observations', [f.application.id, f.definitionId, 0, 'v1', JSON.stringify(observations)]), code('55000'));
    await assert.rejects(exportReport(), code('55000'));
    // „Nie można cofnąć w aplikacji ani ponownie przypisać.”
    await as(role);
    await assert.rejects(h.insert('applications', { company_id: f.companyId, recruitment_id: f.recruitment.id, candidate_id: f.candidate.id }), code('23505'));
    // „Zapis nie usuwa danych. Inne rekrutacje się nie zmieniają. Bez wiadomości.”
    assert.deepEqual(await kept(), [1, 1, 1]);
    await untouched(sibling);
    assert.deepEqual(await messages(), messagesBefore);

    const after = await candidatePage(role, f);
    assert.match(after, /Wycofany/);
    assert.ok(!after.includes(link)); assert.ok(after.includes(`/withdrawal/${sibling.application.id}`));
    const done = await page(role, f);
    noForm(done); assert.ok(done.includes(withdrawalMessages.already)); assert.match(done, /Status: <strong>Wycofany/);
  });

  await t.test('bez potwierdzenia albo klucza serwer nic nie zapisuje', async () => {
    for (const confirmation of [undefined, '', 'on', 'true']) {
      const fields = { request_key: randomUUID(), ...(confirmation === undefined ? {} : { confirmation }) };
      assert.deepEqual(await submit('owner', a, fields), { error: withdrawalMessages.confirm });
    }
    for (const request_key of ['', 'x']) assert.deepEqual(await submit('owner', a, { ...goodForm(), request_key }), { error: withdrawalMessages.refresh });
    assert.deepEqual(revalidated, []);
    await untouched(a);
  });

  await t.test('tylko odczyt: brak odnośnika i formularza, odmowa w akcji i w bazie', async () => {
    assert.doesNotMatch(await candidatePage('viewer', a), /withdrawal/);
    const html = await page('viewer', a);
    noForm(html); assert.ok(html.includes(withdrawalMessages.readOnly));
    const calls = [];
    assert.deepEqual(await submit('viewer', a, goodForm(), { calls }), { error: withdrawalMessages.readOnly });
    assert.deepEqual(calls, []);
    for (const role of ['viewer', 'otherOwner', 'outsider', 'anon']) {
      await as(role);
      await assert.rejects(call('public.withdraw_competency_test_access', [JSON.stringify({ kind: 'application', application_id: a.application.id, reason: 'candidate_withdrawn' }), randomUUID()]), unavailable, role);
    }
    await untouched(a);
  });

  await t.test('zgłoszenie innej firmy i nieistniejące dają tę samą odpowiedź', async () => {
    const missing = randomUUID();
    const own = routeOf(a);
    const results = [];
    for (const route of [{ ...own, applicationId: b.application.id }, { ...own, applicationId: missing },
      { ...own, candidateId: b.candidate.id, applicationId: b.application.id }, { ...own, candidateId: missing, applicationId: missing }]) {
      const calls = [];
      results.push(await submit('owner', a, goodForm(), { route, calls }));
      assert.deepEqual(calls, []);
      await assert.rejects(page('owner', a, route), NotFound);
    }
    for (const result of results) assert.deepEqual(result, { error: withdrawalMessages.missing });
    // Bez potwierdzenia też nie widać różnicy.
    for (const applicationId of [b.application.id, missing]) assert.deepEqual(await submit('owner', a, {}, { route: { ...own, applicationId } }), { error: withdrawalMessages.missing });
    // Cudza i nieistniejąca firma w adresie; osoba niezalogowana.
    for (const companyId of [b.companyId, missing]) {
      await assert.rejects(submit('owner', b, goodForm(), { route: { ...routeOf(b), companyId } }), NotFound);
      await assert.rejects(page('owner', b, { ...routeOf(b), companyId }), NotFound);
    }
    await assert.rejects(submit('anon', a), Redirect);
    // Baza także odpowiada tak samo na cudze i nieistniejące zgłoszenie.
    const codes = [];
    for (const id of [b.application.id, missing]) {
      await as('owner');
      codes.push(await call('public.withdraw_competency_test_access', [JSON.stringify({ kind: 'application', application_id: id, reason: 'candidate_withdrawn' }), randomUUID()]).then(() => 'ok', e => `${e.code} ${e.message}`));
    }
    assert.equal(codes[0], codes[1]);
    await untouched(b); await untouched(a);
  });

  await t.test('zajęte zgłoszenie: jasny komunikat i brak zapisu; ponowienie z tym samym kluczem daje jeden zapis', async () => {
    const { f, s } = await env.started({ tenant: a }); // test w trakcie rozwiązywania
    const fields = goodForm();
    const rival = await env.connect();
    await rival.query('begin');
    await rival.query('select 1 from public.applications where id=$1 for update', [f.application.id]);
    assert.deepEqual(await submit('recruiter', f, fields), { error: withdrawalMessages.busy });
    assert.deepEqual(revalidated, []);
    await untouched(f);
    await rival.query('rollback');

    assert.deepEqual(await submit('recruiter', f, fields), saved);
    const first = await records(f);
    assert.equal(first.length, 1);
    await env.asGateway();
    await assert.rejects(call('private.inspect_candidate_competency_test', [hash(s.session)]), unavailable, 'rozpoczęty test też się zatrzymuje');
    // Utracona odpowiedź i ponowienie wyścigiem: odczyt sprzed zapisu, funkcja bazy dostaje ten sam klucz.
    const calls = [];
    assert.deepEqual(await submit('recruiter', f, fields, { staleStatus: 'new', calls }), saved);
    assert.equal(calls.length, 1); assert.equal(calls[0][1].request_key, fields.request_key);
    // Zwykłe ponowienie i spóźniona druga karta: stan jest już zapisany.
    for (const again of [fields, goodForm()]) {
      const none = [];
      assert.deepEqual(await submit('recruiter', f, again, { calls: none }), { saved: true, message: withdrawalMessages.already });
      assert.deepEqual(none, []);
    }
    assert.deepEqual(await records(f), first);
    // Klucz użyty już dla innego zgłoszenia nie zapisuje niczego.
    const other = await env.seed({ tenant: a });
    assert.deepEqual(await submit('recruiter', other, fields), { error: withdrawalMessages.busy });
    await untouched(other);
  });

  await t.test('bez wydanego testu i po zamknięciu rekrutacji zapis działa', async () => {
    const never = await env.seed({ tenant: a, shortlist: false });
    assert.match(await page('recruiter', never), /<form/);
    assert.deepEqual(await submit('recruiter', never), saved);
    assert.equal((await state(never)).status, 'withdrawn');

    const closed = await env.seed({ owner: users.outsider });
    await h.asUser(users.outsider);
    await db.query("update public.recruitments set status='closed' where id=$1", [closed.recruitment.id]);
    assert.match(await page('outsider', closed), /<form/);
    assert.deepEqual(await submit('outsider', closed), saved);
    assert.equal((await records(closed)).length, 1);
  });

  await t.test('odrzucony i zatrudniony: status zostaje, ekran i serwer mówią dlaczego', async () => {
    for (const [status, label] of [['rejected', 'Odrzucony'], ['hired', 'Zatrudniony']]) {
      const f = await env.seed({ tenant: a, shortlist: false });
      await h.asUser(users.owner);
      await db.query('update public.applications set status=$1 where id=$2', [status, f.application.id]);
      assert.doesNotMatch(await candidatePage('owner', f), /withdrawal/);
      const html = await page('owner', f);
      noForm(html); assert.ok(html.includes(`końcowy status „${label}”`));
      const calls = [];
      const result = await submit('owner', f, goodForm(), { calls });
      assert.ok(result.error.includes(label)); assert.deepEqual(calls, []);
      await untouched(f, status);
    }
  });

  await t.test('SC-014k: status zmieniony tuż przed zapisem — ten sam komunikat; aplikacja działa też na bazie sprzed migracji', async () => {
    for (const status of ['rejected', 'hired']) {
      const f = await env.seed({ tenant: a, shortlist: false });
      await h.asUser(users.owner);
      await db.query('update public.applications set status=$1 where id=$2', [status, f.application.id]);
      const calls = [];
      assert.deepEqual(await submit('recruiter', f, goodForm(), { staleStatus: 'new', calls }), { error: finishedText(status) });
      assert.equal(calls.length, 1, 'odmówiła baza, nie wcześniejszy odczyt');
      assert.deepEqual(revalidated, []);
      await untouched(f, status);
    }
    await h.asAdmin();
    await db.exec(readFileSync(resolve(root, 'supabase/rollbacks/20261223090000_r1_withdrawal_final_status_down.sql'), 'utf8'));
    const [open, hired] = [await env.seed({ tenant: a }), await env.seed({ tenant: a, shortlist: false })];
    const fields = goodForm();
    assert.deepEqual(await submit('recruiter', open, fields), saved);
    assert.deepEqual(await submit('recruiter', open, fields, { staleStatus: 'new' }), saved);
    assert.equal((await records(open)).length, 1);
    await h.asUser(users.owner);
    await db.query("update public.applications set status='hired' where id=$1", [hired.application.id]);
    assert.deepEqual(await submit('recruiter', hired), { error: finishedText('hired') });
    await untouched(hired, 'hired');
  });
});
