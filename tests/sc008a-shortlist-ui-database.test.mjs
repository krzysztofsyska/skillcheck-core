// SC-008a (docs/ROADMAP.md R0, SC-008): dodawanie i usuwanie kandydata z shortlisty na ekranie
// analizy. Natywny PostgreSQL, pełny łańcuch migracji, prawdziwe akcje serwera i prawdziwa strona
// (page.tsx, controls.tsx), dwie fikcyjne firmy. Podmienione są tylko Next i klient Data API,
// który tłumaczy wywołania na SQL pod rolą zalogowanej osoby (uprawnienia i RLS wykonuje baza).
// Sposób ładowania plików jak w tests/sc005-cv-result-roles-database.test.mjs.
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
import { activeBoot, hash, users } from './helpers/competency-active-fixture.mjs';
import { screeningEvidenceAiContract } from '../lib/screening-ai.ts';
import { shortlistState } from '../lib/screening-shortlist.ts';

class Redirect extends Error { constructor(to) { super(`redirect ${to}`); this.to = to; } }
class NotFound extends Error { constructor() { super('not found'); } }
const root = fileURLToPath(new URL('../', import.meta.url));
let currentClient;
let revalidated = [];
const mocks = {
  'next/link': { __esModule: true, default: ({ children, href, ...rest }) => React.createElement('a', { href, ...rest }, children) },
  'next/navigation': { notFound: () => { throw new NotFound(); }, redirect: to => { throw new Redirect(to); }, useRouter: () => ({ refresh() {} }),
    unstable_rethrow: error => { if (error instanceof Redirect || error instanceof NotFound) throw error; } },
  'server-only': {},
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
    if (id.endsWith('.css')) return { __esModule: true, default: new Proxy({}, { get: (_, key) => String(key) }) };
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
const screeningDir = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/screening';
const actions = () => appModule(resolve(root, screeningDir, 'actions.ts'));

const ident = value => { assert.match(value, /^[a-z_][a-z_0-9]*$/); return `"${value}"`; };
const bind = value => (value !== null && typeof value === 'object' ? JSON.stringify(value) : value);
/** Klient Data API (tylko odczyt tabel i rpc) wykonywany jako SQL pod rolą ustawioną w bazie. */
function dataApiClient(db, userId) {
  const builder = (name, args) => {
    const filters = []; const conditions = []; const orders = [];
    let fields = '*'; let limit = 1000; let offset = 0; let single = false;
    async function execute() {
      const values = []; const p = value => { values.push(bind(value)); return `$${values.length}`; };
      let source = `public.${ident(name)}`; let scalar = false;
      if (args) {
        const meta = (await db.query("select proretset from pg_proc where pronamespace='public'::regnamespace and proname=$1", [name])).rows[0];
        scalar = !meta?.proretset;
        source += `(${Object.entries(args).map(([key, value]) => `${ident(key)} => ${p(value)}`).join(',')})`;
      }
      const all = [...filters.map(([key, value]) => `${ident(key)} = ${p(value)}`), ...conditions.map(make => make(p))];
      const where = all.length ? ` where ${all.join(' and ')}` : '';
      const sql = scalar ? `select ${source} as row`
        : `select row_to_json(r) as row from (select ${fields} from ${source}${where}${orders.length ? ` order by ${orders.join(',')}` : ''} limit ${limit} offset ${offset}) r`;
      try {
        const data = (await db.query(sql, values)).rows.map(item => item.row);
        return { data: scalar || single ? data[0] ?? null : data, error: null };
      } catch (error) { return { data: null, error: { code: error.code ?? 'TEST_ADAPTER_ERROR', message: error.message } }; }
    }
    return {
      select(value = '*') { fields = value === '*' ? '*' : value.split(',').map(item => ident(item.trim())).join(','); return this; },
      eq(key, value) { filters.push([key, value]); return this; },
      gt(key, value) { conditions.push(p => `${ident(key)} > ${p(value)}`); return this; },
      is(key, value) { assert.equal(value, null); conditions.push(() => `${ident(key)} is null`); return this; },
      in(key, values) { conditions.push(p => `${ident(key)}::text in (${values.map(p).join(',')})`); return this; },
      order(key, options) { orders.push(`${ident(key)}${options?.ascending === false ? ' desc' : ''}`); return this; },
      limit(value) { limit = value; return this; },
      range(from, to) { offset = from; limit = to - from + 1; return this; },
      maybeSingle() { single = true; return this; },
      then(done, failed) { return execute().then(done, failed); },
    };
  };
  return {
    auth: { async getUser() { return { data: { user: userId ? { id: userId } : null }, error: null }; } },
    from: table => builder(table), rpc: (name, args = {}) => builder(name, args),
  };
}

const form = fields => { const data = new FormData(); for (const [key, value] of Object.entries(fields)) data.append(key, value); return data; };
const good = ['meets', 'meets', 'meets', 'meets', 'meets'];
const changedText = /^Nic nie dodano: analiza, przegląd albo shortlista zmieniły się/;

// Jednostkowo: stan shortlisty dla analizy, która jeszcze nie jest zakończona.
const unitRanking = reason => ({ application_id: randomUUID(), analysis_id: null, review_id: null, rank: null, rankable: false,
  eligibility_reason: reason, raw_score: null, coverage: null, total_criteria: 5, known_criteria: 0, below_count: 0, meets_count: 0,
  above_count: 0, insufficient_data_count: 5, suggested_shortlist: false, ranking_policy_version: 'screening-ranking-v1',
  shortlist_entry_id: null, shortlist_snapshot_current: null });
const unitState = (status, { stale, row = unitRanking(status) } = {}) => shortlistState({ row,
  analysis: { id: randomUUID(), execution_status: status }, historical: false, stale, materialProblem: '' });
const staleText = 'Wynik jest nieaktualny. Uruchom nową analizę i zatwierdź jej wynik.';
const waitingText = 'Poczekaj na zakończenie analizy, a potem zatwierdź jej wynik.';
const retryText = 'Najpierw ponów analizę i zatwierdź jej wynik.';

test('SC-008a jednostkowo: nieukończona analiza na nieaktualnym materiale mówi o nieaktualności, bez analizy zostaje stary tekst', () => {
  for (const [status, oldText] of [['pending', waitingText], ['processing', waitingText], ['failed', retryText], ['cancelled', retryText]]) {
    assert.deepEqual(unitState(status, { stale: true }), { entryId: null, outdated: false, source: null, missing: staleText }, `${status} + stale`);
    assert.deepEqual(unitState(status, { stale: false }), { entryId: null, outdated: false, source: null, missing: oldText }, `${status} bez stale`);
  }
});

test('SC-008a jednostkowo: nieczytelny wiersz rankingu daje brak stanu, a nie formularz', () => {
  assert.equal(shortlistState({ row: null, analysis: { id: randomUUID(), execution_status: 'completed' }, historical: false, stale: false, materialProblem: '' }), null);
  assert.equal(shortlistState({ row: null, analysis: null, historical: false, stale: false, materialProblem: '' }), null);
});

test('SC-008a: shortlista z ekranu analizy, role i warunki bazy na pełnym łańcuchu migracji', async t => {
  const env = await activeBoot(t, { fullChain: true });
  const { db, h, call } = env;
  for (const key of ['EXERCISE_AI_ENABLED', 'COMPETENCY_CANDIDATE_PREVIEW', 'VERCEL_ENV', 'SCREENING_AI_ENABLED']) {
    const before = process.env[key];
    delete process.env[key];
    t.after(() => { if (before === undefined) delete process.env[key]; else process.env[key] = before; });
  }

  const as = async role => {
    await h.asUser(role === 'anon' ? null : users[role], role === 'anon' ? 'anon' : 'authenticated');
    currentClient = dataApiClient(db, role === 'anon' ? null : users[role]);
  };
  const admin = async (sql, args = []) => { await h.asAdmin(); return (await db.query(sql, args)).rows; };
  const routeOf = who => ({ companyId: who.companyId, recruitmentId: who.recruitment.id, applicationId: who.application.id });
  const page = async (role, who, searchParams = {}) => {
    await as(role);
    const Page = appModule(resolve(root, screeningDir, 'page.tsx')).default;
    return renderToStaticMarkup(await Page({ params: Promise.resolve(routeOf(who)), searchParams: Promise.resolve(searchParams) }));
  };
  /** Sekcja shortlisty tak, jak widzi ją dana rola. */
  const section = async (role, who, searchParams) => {
    const html = (await page(role, who, searchParams)).match(/<section aria-label="Shortlista">.*?<\/section>/s)?.[0];
    assert.ok(html, 'sekcja shortlisty na ekranie');
    return html;
  };
  /** Ukryte pola formularza dodania: dokładnie to, co wyśle przeglądarka. */
  const shownForm = html => Object.fromEntries([...html.matchAll(/<input type="hidden" name="(analysisId|reviewId|policyVersion)" value="([^"]*)"/g)].map(m => [m[1], m[2]]));
  const add = async (role, who, fields) => { await as(role); revalidated = []; return actions().addToShortlist(routeOf(who), {}, form(fields)); };
  const remove = async (role, who, entryId, route = routeOf(who)) => { await as(role); revalidated = []; return actions().removeFromShortlist(route, entryId, {}, form({})); };
  const entries = who => admin('select * from public.recruitment_shortlist_entries where application_id=$1 order by selected_at, id', [who.application.id]);
  const active = async who => (await entries(who)).filter(e => e.removed_at === null);
  const snapshot = async () => JSON.stringify(await admin('select * from public.recruitment_shortlist_entries order by id'));
  const noForm = html => assert.doesNotMatch(html, /<form|<input|<button/);
  const cannotAdd = (html, text) => { noForm(html); assert.match(html, /Nie można teraz dodać tej osoby do shortlisty\./); assert.match(html, text); };

  // Firma A: owner, rekruter, tylko odczyt. Firma B: własny owner i własna zatwierdzona analiza.
  const seeded = await env.seed({ shortlist: false });
  await h.asUser(users.owner);
  for (const role of ['recruiter', 'viewer']) await h.insert('company_members', { company_id: seeded.companyId, user_id: users[role], role });
  const candidate = () => h.candidate(seeded);
  const approved = async () => h.completedApplication(await candidate(), good);
  const foreign = await h.completedApplication(await env.seed({ owner: users.otherOwner, shortlist: false }), good);
  const applicationState = who => admin('select status, updated_at::text from public.applications where id=$1', [who.application.id]);

  await t.test('owner i rekruter dodają i usuwają; wpis jest ręczny i niczego nie zmienia w zgłoszeniu', async () => {
    for (const role of ['owner', 'recruiter']) {
      const who = await approved();
      const before = await applicationState(who);
      let html = await section(role, who);
      assert.match(html, /Tej osoby nie ma na shortliście\./);
      assert.match(html, /To nie jest decyzja o zatrudnieniu ani odrzuceniu\. Samo dodanie niczego nie wysyła kandydatowi\./);
      assert.doesNotMatch(html, /Automatycznie/, 'bez automatu nie wspominamy o nim');
      const fields = shownForm(html);
      assert.deepEqual(fields, { analysisId: who.analysis_id, reviewId: who.reviewId, policyVersion: 'screening-ranking-v1' });

      assert.deepEqual(await add(role, who, fields), { saved: true, message: 'Dodano do shortlisty.' });
      assert.deepEqual(revalidated, [[`/dashboard/${who.companyId}/recruitments/${who.recruitment.id}`, 'layout']]);
      const [entry, ...rest] = await entries(who);
      assert.equal(rest.length, 0);
      assert.deepEqual([entry.source, entry.selected_by, entry.analysis_id, entry.review_id, entry.note, entry.removed_at],
        ['manual', users[role], who.analysis_id, who.reviewId, null, null]);

      html = await section(role, who);
      assert.match(html, /Ta osoba jest na shortliście\./);
      assert.match(html, /Usuń z shortlisty/);
      assert.doesNotMatch(html, /Dodaj do shortlisty|starszej analizie/);

      assert.deepEqual(await remove(role, who, entry.id), { saved: true, message: 'Usunięto z shortlisty.' });
      assert.equal(revalidated.length, 1);
      const [gone] = await entries(who);
      assert.ok(gone.removed_at);
      assert.equal(gone.removed_by, users[role]);
      assert.match(await section(role, who), /Dodaj do shortlisty/);
      // Drugie usunięcie ze starej karty: czytelna odmowa, bez zmiany.
      const state = await snapshot();
      assert.match((await remove(role, who, entry.id)).error, /^Nic nie usunięto/);
      assert.equal(await snapshot(), state);
      assert.deepEqual(await applicationState(who), before, 'status zgłoszenia bez zmian');
    }
  });

  await t.test('tylko odczyt widzi stan bez formularza; pozostali nie widzą nic; akcje i baza odmawiają', async () => {
    const on = await approved(), off = await approved();
    const fields = shownForm(await section('owner', off));
    assert.ok((await add('owner', on, shownForm(await section('owner', on)))).saved);
    const [entry] = await active(on);
    const before = await snapshot();

    for (const [who, text] of [[on, /Ta osoba jest na shortliście/], [off, /Tej osoby nie ma na shortliście/]]) {
      const html = await section('viewer', who);
      assert.match(html, text);
      noForm(html);
    }
    assert.deepEqual(await add('viewer', off, fields), { error: 'Masz dostęp tylko do odczytu.' });
    assert.deepEqual(await remove('viewer', on, entry.id), { error: 'Masz dostęp tylko do odczytu.' });
    for (const role of ['otherOwner', 'outsider', 'anon']) {
      const refused = error => (role === 'anon' ? error instanceof Redirect && error.to === '/login' : error instanceof NotFound);
      await assert.rejects(page(role, on), refused, `${role} strona`);
      await assert.rejects(add(role, off, fields), refused, `${role} dodanie`);
      await assert.rejects(remove(role, on, entry.id), refused, `${role} usunięcie`);
    }
    // Ostatnia bramka: ta sama odmowa wprost w bazie, z pominięciem akcji.
    for (const role of ['viewer', 'otherOwner', 'outsider', 'anon']) {
      await as(role);
      await assert.rejects(call('public.add_recruitment_shortlist_entry', [off.application.id, 'manual', fields.analysisId, fields.reviewId, fields.policyVersion]),
        error => error.code === '42501', `${role} dodanie w bazie`);
      await as(role);
      await assert.rejects(call('public.remove_recruitment_shortlist_entry', [entry.id]), error => error.code === '42501', `${role} usunięcie w bazie`);
    }
    assert.equal(await snapshot(), before);

    // Właściciel firmy B: przez własną firmę nie sięgnie zgłoszenia ani wpisu firmy A.
    const mixed = { ...routeOf(foreign), applicationId: off.application.id };
    await as('otherOwner');
    assert.deepEqual(await actions().addToShortlist(mixed, {}, form(fields)), { error: 'Nie znaleziono zgłoszenia.' });
    assert.match((await remove('otherOwner', foreign, entry.id)).error, /^Nic nie usunięto/);
    // Wpis innego kandydata tej samej firmy: baza by go przyjęła, akcja wiąże go ze zgłoszeniem.
    assert.match((await remove('owner', off, entry.id)).error, /^Nic nie usunięto/);
    assert.equal(await snapshot(), before);
  });

  await t.test('bez aktualnej, zatwierdzonej analizy nie ma formularza, a akcja i baza odmawiają', async () => {
    const before = await snapshot();
    const none = await candidate();
    cannotAdd(await section('owner', none), /Najpierw uruchom analizę CV i zatwierdź jej wynik\./);

    const running = { ...await candidate() };
    await h.start(running);
    cannotAdd(await section('owner', running), /Poczekaj na zakończenie analizy, a potem zatwierdź jej wynik\./);

    const unreviewed = await h.completedApplication(await candidate(), good, null);
    cannotAdd(await section('owner', unreviewed), /Najpierw sprawdź i zatwierdź analizę\./);
    // Podrobiony formularz z cudzym przeglądem.
    const other = await approved();
    assert.match((await add('owner', unreviewed, { analysisId: unreviewed.analysis_id, reviewId: other.reviewId, policyVersion: 'screening-ranking-v1' })).error, changedText);

    const again = await h.completedApplication(await candidate(), good, 'needs_reanalysis');
    cannotAdd(await section('owner', again), /Przegląd wymaga ponownej analizy\./);
    assert.match((await add('owner', again, { analysisId: again.analysis_id, reviewId: again.reviewId, policyVersion: 'screening-ranking-v1' })).error,
      /^Nic nie dodano: ta osoba nie ma teraz aktualnej, zatwierdzonej analizy\./);

    for (const bad of [{}, { analysisId: 'x', reviewId: other.reviewId, policyVersion: 'screening-ranking-v1' },
      { analysisId: other.analysis_id, reviewId: '', policyVersion: 'screening-ranking-v1' },
      { analysisId: other.analysis_id, reviewId: other.reviewId, policyVersion: "v1'; --" }]) {
      assert.deepEqual(await add('owner', other, bad), { error: 'Odśwież stronę i spróbuj ponownie.' });
    }
    assert.deepEqual(await remove('owner', other, 'x'), { error: 'Odśwież stronę i spróbuj ponownie.' });
    assert.match((await add('owner', other, { analysisId: other.analysis_id, reviewId: other.reviewId, policyVersion: 'screening-ranking-v2' })).error, changedText);
    assert.equal(await snapshot(), before);
  });

  await t.test('zmiana po otwarciu strony i podwójne dodanie: komunikat, żadnego cichego wpisu', async () => {
    // Nowy przegląd tej samej analizy.
    const reviewed = await approved();
    const oldReview = shownForm(await section('recruiter', reviewed));
    await h.review(reviewed, reviewed.analysis_id);
    assert.match((await add('recruiter', reviewed, oldReview)).error, changedText);
    assert.equal((await entries(reviewed)).length, 0);
    assert.ok((await add('recruiter', reviewed, shownForm(await section('recruiter', reviewed)))).saved, 'po odświeżeniu działa');

    // Nowsza analiza w toku: baza nadal przyjęłaby stary wynik, akcja nie.
    const newer = await approved();
    const oldAnalysis = shownForm(await section('owner', newer));
    const started = await h.start(newer, { promptVersion: 'screening-v1-next', force: true });
    cannotAdd(await section('owner', newer), /Poczekaj na zakończenie analizy/);
    assert.match((await add('owner', newer, oldAnalysis)).error, changedText);
    await h.complete(newer, started, good);
    await h.review(newer, started.analysis_id);
    assert.match((await add('owner', newer, oldAnalysis)).error, changedText);
    cannotAdd(await section('owner', newer, { analysis: newer.analysis_id }), /Oglądasz starszą wersję analizy\. Otwórz najnowszą\./);
    assert.equal((await entries(newer)).length, 0);

    // Dwie karty: drugie dodanie nie tworzy wpisu.
    const twice = await approved();
    const fields = shownForm(await section('owner', twice));
    assert.ok((await add('owner', twice, fields)).saved);
    const state = await snapshot();
    assert.match((await add('recruiter', twice, fields)).error, changedText);
    assert.deepEqual(revalidated, []);
    assert.equal(await snapshot(), state);

    // Wpis ze starszego przeglądu: strona to mówi, usunięcie i ponowne dodanie odświeża wybór.
    await h.review(twice, twice.analysis_id);
    let html = await section('owner', twice);
    assert.match(html, /Ten wybór opiera się na starszej analizie, starszym przeglądzie albo danych zmienionych po dodaniu\. Aby go zaktualizować/);
    const viewer = await section('viewer', twice);
    assert.match(viewer, /starszej analizie/);
    assert.doesNotMatch(viewer, /Aby go zaktualizować/);
    assert.ok((await remove('owner', twice, (await active(twice))[0].id)).saved);
    assert.ok((await add('owner', twice, shownForm(await section('owner', twice)))).saved);
    html = await section('owner', twice);
    assert.doesNotMatch(html, /starszej analizie/);
  });

  await t.test('analiza z macierzą dowodów (v2): bez miejsca w rankingu, dodanie ręczne działa', async () => {
    const who = await candidate();
    const c = screeningEvidenceAiContract;
    const fingerprint = (await admin("select private.screening_material($1,false)->>'input_fingerprint' v", [who.application.id]))[0].v;
    await as('owner');
    const started = (await db.query('select * from public.start_screening_analysis($1,$2,$3,$4,$5,$6,$7,$8,$9,false)', [who.application.id, fingerprint,
      c.payload_schema_version, c.result_schema_version, c.prompt_version, c.provider, c.model, c.model_revision, randomUUID()])).rows[0];
    await h.asWorker();
    const claimed = (await db.query('select * from public.claim_screening_attempt_v2($1)', [started.attempt_id])).rows[0];
    await db.query('select public.complete_screening_evidence($1,$2,$3,$4,$5::jsonb)', [started.attempt_id, claimed.lease_token, claimed.input_fingerprint,
      claimed.analysis_contract_hash, JSON.stringify(claimed.criteria_snapshot.map((item, i) => ({ criterion_id: item.id, explanation: 'Dane fikcyjne.',
        verdict: i ? 'missing' : 'supported', evidence: i ? [] : [{ start: 0, end: 3, quote: 'SQL', document_id: claimed.candidate_document_id }] })))]);
    cannotAdd(await section('recruiter', who), /Najpierw sprawdź i zatwierdź analizę\./);

    const rowReview = async (criterion, intent) => {
      await as('recruiter');
      const row = (await currentClient.from('screening_criterion_results').select('*').eq('analysis_id', started.analysis_id).eq('criterion_id', criterion).maybeSingle()).data;
      const result = await actions().reviewEvidenceRow(routeOf(who), started.analysis_id, row.id, {}, form({ updatedAt: row.updated_at ?? '', intent }));
      assert.ok(result.saved, result.error);
    };
    const approve = async () => {
      const [{ v }] = await admin('select latest_review_version v from public.screening_analysis_versions where id=$1', [started.analysis_id]);
      await as('recruiter');
      const result = await actions().reviewAnalysis(routeOf(who), started.analysis_id, {}, form({ reviewVersion: String(v), disposition: 'approved', confirmed: 'on' }));
      assert.ok(result.saved, result.error);
    };
    for (const item of claimed.criteria_snapshot) await rowReview(item.id, 'accepted');
    await approve();
    const fields = shownForm(await section('recruiter', who));
    // Wiersz zmieniony po zatwierdzeniu: zatwierdzenie i formularz przestają obowiązywać.
    await rowReview(claimed.criteria_snapshot[0].id, 'rejected');
    cannotAdd(await section('recruiter', who), /Wiersze macierzy zmieniono po zatwierdzeniu\. Zatwierdź analizę ponownie\./);
    assert.match((await add('recruiter', who, fields)).error, /^Nic nie dodano/);
    assert.equal((await entries(who)).length, 0);

    await approve();
    assert.ok((await add('recruiter', who, shownForm(await section('recruiter', who)))).saved);
    await as('recruiter');
    const ranked = await h.row(who);
    assert.deepEqual([ranked.rank, ranked.suggested_shortlist, ranked.eligibility_reason], [null, false, 'insufficient_evidence']);
    assert.equal((await active(who))[0].source, 'manual');
  });

  await t.test('R1: test kompetencji dostaje tylko osoba dodana tą akcją; usunięcie blokuje test, powrót go odblokowuje', async () => {
    const listed = { ...await approved(), definitionId: seeded.definitionId };
    const unlisted = { ...await approved(), definitionId: seeded.definitionId };
    const refused = error => error.code === 'PT404';
    await assert.rejects(env.issue(listed), refused, 'przed dodaniem');
    const fields = shownForm(await section('recruiter', listed));
    assert.ok((await add('recruiter', listed, fields)).saved);
    const grants = who => admin('select id from private.competency_test_grants where application_id=$1', [who.application.id]);
    assert.deepEqual(await grants(listed), [], 'samo dodanie nie wydaje dostępu');
    const grant = await env.issue(listed);
    await assert.rejects(env.issue(unlisted), refused, 'osoba niedodana');
    assert.deepEqual(await grants(unlisted), []);

    // Drugi test (nowa wersja zadania) zostaje nieotwarty, pierwszy kandydat zaczyna.
    const other = await env.seed({ tenant: seeded, shortlist: false });
    const unopened = await env.issue({ ...listed, definitionId: other.definitionId });
    const session = hash((await env.exchange(grant)).session);
    await call('private.start_candidate_competency_test', [session, randomUUID()]);
    const candidateCall = async (name, args) => { await env.asGateway(); return call(name, args); };
    const answer = JSON.stringify({ workSample: 'Fikcyjna odpowiedź.' });

    assert.match(await section('recruiter', listed), /Dopóki osoba nie wróci na shortlistę, nie otworzy testu kompetencji ani nie dokończy już rozpoczętego, a czas testu biegnie dalej\./);
    assert.match(await section('recruiter', listed), /Jeśli jest finalistą sesji Assessment Center, w tej sesji też nie da się do tego czasu zapisać dla niej niczego nowego\./);
    assert.ok((await remove('recruiter', listed, (await active(listed))[0].id)).saved);
    await assert.rejects(env.exchange(unopened), refused, 'nieotwarty link po usunięciu');
    await assert.rejects(candidateCall('private.submit_candidate_competency_test', [session, answer, randomUUID()]), refused, 'rozpoczęty test po usunięciu');
    assert.equal((await grants(listed)).length, 2, 'usunięcie nie kasuje dostępów');
    assert.equal((await admin('select id from public.competency_test_attempts where application_id=$1', [listed.application.id])).length, 1, 'ani podejścia');

    assert.ok((await add('recruiter', listed, fields)).saved);
    assert.ok((await env.exchange(unopened)).session, 'nieotwarty link po powrocie');
    await candidateCall('private.submit_candidate_competency_test', [session, answer, randomUUID()]);
  });

  // SC-008e (#1082): te same przyciski, a potem prawdziwa strona rekrutacji pod rolą i RLS każdej osoby.
  await t.test('SC-008e: strona rekrutacji pokazuje, kto jest teraz na shortliście, też po usunięciu i powrocie', async () => {
    const recruitment = async (role, who) => {
      await as(role);
      const html = renderToStaticMarkup(await appModule(resolve(root, 'app/dashboard/[companyId]/recruitments/[recruitmentId]/page.tsx'))
        .default({ params: Promise.resolve({ companyId: who.companyId, recruitmentId: who.recruitment.id }) })).replace(/<!-- -->/g, '');
      const part = html.match(/<h2 id="shortlista">Shortlista \((\d+)\)<\/h2>([\s\S]*?)<h2 id="preselekcja">/);
      assert.ok(part, `${role}: sekcja shortlisty`);
      return { count: Number(part[1]), shown: [...part[2].matchAll(/applications\/([0-9a-f-]+)\/exercises"/g)].map(m => m[1]) };
    };
    const who = await approved();
    const expectShown = async on => {
      const listed = (await admin('select application_id from public.recruitment_shortlist_entries where recruitment_id=$1 and removed_at is null order by 1', [seeded.recruitment.id])).map(e => e.application_id);
      assert.equal(listed.includes(who.application.id), on);
      for (const role of ['owner', 'recruiter', 'viewer'])
        assert.deepEqual(await recruitment(role, seeded), { count: listed.length, shown: listed }, role);
    };
    const put = async () => assert.ok((await add('recruiter', who, shownForm(await section('recruiter', who)))).saved);
    const drop = async () => assert.ok((await remove('recruiter', who, (await active(who))[0].id)).saved);
    await expectShown(false);
    await put(); await expectShown(true);
    await drop(); await expectShown(false);
    await put(); await expectShown(true);
    assert.equal((await entries(who)).length, 2, 'historia zostaje w bazie');
    assert.deepEqual(await recruitment('otherOwner', foreign), { count: 0, shown: [] });
    for (const role of ['otherOwner', 'outsider']) await assert.rejects(recruitment(role, seeded), error => error instanceof NotFound, role);
  });

  // SC-016u (#710): te same przyciski shortlisty, a potem prawdziwa strona i akcje sesji Assessment Center.
  await t.test('SC-016u: finalista poza shortlistą — oznaczenie w szkicu i w otwartej sesji, przyczyna odmowy z bazy', async () => {
    const before = Object.fromEntries(['VERCEL_ENV', 'AC_PAIRED_SHEETS_PREVIEW'].map(key => [key, process.env[key]]));
    Object.assign(process.env, { VERCEL_ENV: 'preview', AC_PAIRED_SHEETS_PREVIEW: 'true' });
    const recruitmentDir = resolve(root, 'app/dashboard/[companyId]/recruitments/[recruitmentId]');
    const ac = () => appModule(resolve(recruitmentDir, 'assessment-center/actions.ts'));
    const sheets = () => appModule(resolve(recruitmentDir, 'paired-assessor-actions.ts'));
    const route = { companyId: seeded.companyId, recruitmentId: seeded.recruitment.id };
    const saved = { saved: true };
    const refusal = { error: 'Nie zapisano, bo tej osoby nie ma teraz na shortliście. Dodaj ją do shortlisty w nowej karcie, a potem wróć tutaj i zapisz ponownie.' };
    const run = async (role, name, args, fields = {}) => { await as(role); return ac()[name](route, ...args, {}, form(fields)); };
    const acPage = async role => {
      await as(role);
      return renderToStaticMarkup(await appModule(resolve(recruitmentDir, 'assessment-center/page.tsx')).default({ params: Promise.resolve(route) }));
    };
    const drop = async who => assert.ok((await remove('recruiter', who, (await active(who))[0].id)).saved);
    const restore = async who => assert.ok((await add('recruiter', who, shownForm(await section('recruiter', who)))).saved);
    const marks = html => html.match(/Ta osoba nie jest już na shortliście\./g)?.length ?? 0;
    try {
      const gone = await approved(), stays = await approved();
      await restore(gone); await restore(stays);
      await admin("insert into sc19_commerce.entitlements(company_id,code,available) values($1,'package:ASSESSMENT_CENTER',1) on conflict (company_id,code) do update set available=1", [route.companyId]);
      await as('owner');
      const definitionId = await call('public.save_exercise_definition', [route.recruitmentId, randomUUID(), JSON.stringify({ kind: 'assessment_center',
        title: 'Symulacja rozmowy', instructions: 'Wyjaśnij zgłoszenie klienta', expectedOutput: 'Rozwiązanie problemu', durationMinutes: 20,
        criteria: [{ competency: 'Komunikacja', below: 'Przerywa', meets: 'Słucha', above: 'Podsumowuje' }] }), 0, seeded.position.id, seeded.position.updated_at]);
      assert.ok(await call('public.ac_session_create', [route.recruitmentId, 'Sesja fikcyjna', ['Komunikacja']]));
      assert.deepEqual(await run('owner', 'addAcSessionStage', [], { kind: 'case_study', title: 'Etap', revision: definitionId }), saved);
      for (const who of [gone, stays]) assert.deepEqual(await run('owner', 'addAcSessionFinalist', [], { application: who.application.id }), saved);

      // Szkic: nigdy nieusunięci, usunięty, dodany z powrotem, znów usunięty.
      for (const role of ['owner', 'recruiter']) assert.equal(marks(await acPage(role)), 0, `${role}: bez usunięcia`);
      await drop(gone);
      for (const role of ['owner', 'recruiter']) assert.equal(marks(await acPage(role)), 1, `${role}: po usunięciu`);
      assert.match(await acPage('owner'), /Poza shortlistą: /);
      await assert.rejects(acPage('viewer'), error => error instanceof NotFound);
      await restore(gone);
      for (const role of ['owner', 'recruiter']) assert.equal(marks(await acPage(role)), 0, `${role}: po powrocie`);
      assert.doesNotMatch(await acPage('owner'), /Poza shortlistą: /);
      await drop(gone);

      // Ostrzeżenie nie blokuje otwarcia. Po otwarciu baza odmawia zapisów i usunięcia z sesji, tak jak mówi ekran.
      assert.deepEqual(await run('owner', 'setAcSessionStatus', ['open']), saved);
      for (const role of ['owner', 'recruiter']) assert.equal(marks(await acPage(role)), 1, `${role}: otwarta sesja`);
      const id = gone.application.id;
      assert.ok((await run('owner', 'removeAcSessionFinalist', [id])).error);
      await as('owner');
      const stageId = (await call('public.ac_session_read', [await call('public.ac_session_find', [route.recruitmentId])])).stages[0].id;
      const pairFields = { first: users.owner, second: users.recruiter };
      const work = { work: 'Fikcyjna praca finalisty w pierwszej próbie.' }, note = { note: 'Fikcyjna notatka eksperta.' };
      assert.deepEqual(await run('recruiter', 'recordAcSessionEntry', [id, stageId, 'first_attempt'], work), refusal);
      assert.deepEqual(await run('recruiter', 'recordAcSessionEntry', [id, null, 'expert_consultation'], note), refusal);
      assert.deepEqual(await run('owner', 'assignAcSessionPair', [stageId, id], pairFields), refusal);
      const sheetRoute = { ...route, applicationId: id, definitionId };
      await as('owner');
      assert.deepEqual(await sheets().assignAssessmentCenterPair(sheetRoute, {}, form(pairFields)), refusal);
      assert.deepEqual(await run('recruiter', 'recordAcSessionEntry', [stays.application.id, null, 'expert_consultation'], note), saved, 'osoba z shortlisty bez zmian');

      await restore(gone);
      assert.equal(marks(await acPage('owner')), 0);
      assert.deepEqual(await run('owner', 'assignAcSessionPair', [stageId, id], pairFields), saved);
      await as('recruiter');
      const pairId = await call('public.ac_find_pair', [id, definitionId]);
      const sheet = { rating: 'meets', evidence: 'Zadał otwarte pytanie.', context: 'Rozmowa z klientem.' };
      const submitSheet = async () => { await as('recruiter'); return sheets().submitAssessmentCenterSheet(sheetRoute, pairId, {}, form(sheet)); };
      await drop(gone);
      assert.deepEqual(await submitSheet(), refusal);
      await restore(gone);
      assert.deepEqual(await submitSheet(), saved);
    } finally { for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  });

  await t.test('tryb „Automatycznie”: strona mówi, że dostęp może powstać bez kliknięcia', async () => {
    process.env.EXERCISE_AI_ENABLED = 'true';
    process.env.COMPETENCY_CANDIDATE_PREVIEW = 'true';
    process.env.VERCEL_ENV = 'preview';
    try {
      const html = await section('owner', await approved());
      assert.match(html, /włączono tryb „Automatycznie”, osoba z shortlisty może dostać dostęp do zatwierdzonego testu kompetencji bez osobnego kliknięcia\. Link do testu nadal przekazujesz sam\./);
    } finally { for (const key of ['EXERCISE_AI_ENABLED', 'COMPETENCY_CANDIDATE_PREVIEW', 'VERCEL_ENV']) delete process.env[key]; }
  });

  await t.test('błąd odczytu rankingu: strona mówi, że shortlisty nie da się sprawdzić, i nie pokazuje formularza', async () => {
    const who = await approved();
    await as('owner');
    // Podmieniony jest tylko odczyt rankingu; reszta strony czyta dane normalnie.
    const read = currentClient.rpc.bind(currentClient);
    currentClient.rpc = (name, args) => name === 'get_screening_ranking'
      ? { eq() { return this; }, then: (done, failed) => Promise.resolve({ data: null, error: { code: 'TEST_READ', message: 'niedostępne' } }).then(done, failed) }
      : read(name, args);
    const Page = appModule(resolve(root, screeningDir, 'page.tsx')).default;
    const html = renderToStaticMarkup(await Page({ params: Promise.resolve(routeOf(who)), searchParams: Promise.resolve({}) }));
    const block = html.match(/<section aria-label="Shortlista">.*?<\/section>/s)?.[0];
    assert.ok(block, 'sekcja shortlisty na ekranie');
    assert.match(block, /Nie udało się sprawdzić shortlisty\. Odśwież stronę\./);
    noForm(block);
    assert.doesNotMatch(block, /Tej osoby nie ma na shortliście|Ta osoba jest na shortliście/);
    assert.equal((await entries(who)).length, 0);
  });

  await t.test('zamknięta rekrutacja: nie można dodać, można usunąć', async () => {
    const on = await approved(), off = await approved(), outdated = await approved();
    const fields = shownForm(await section('owner', off));
    assert.ok((await add('owner', on, shownForm(await section('owner', on)))).saved);
    // Wpis, który po dodaniu stał się nieaktualny: przy zamkniętej rekrutacji nie wolno kazać go usuwać i dodawać ponownie.
    assert.ok((await add('owner', outdated, shownForm(await section('owner', outdated)))).saved);
    await h.review(outdated, outdated.analysis_id);
    await h.asUser(users.owner);
    await db.query("update public.recruitments set status='closed' where id=$1", [seeded.recruitment.id]);
    const before = await snapshot();
    cannotAdd(await section('owner', off), /Rekrutacja jest wstrzymana lub zamknięta\./);
    assert.match((await add('owner', off, fields)).error, /^Nic nie dodano/);
    assert.equal(await snapshot(), before);
    assert.match(await section('owner', on), /Ta osoba jest na shortliście\./);
    const outdatedHtml = await section('owner', outdated);
    assert.match(outdatedHtml, /Ten wybór opiera się na starszej analizie/);
    assert.match(outdatedHtml, /Nie można go teraz zaktualizować: po usunięciu osoba nie mogłaby zostać dodana z powrotem w tej chwili\./);
    assert.doesNotMatch(outdatedHtml, /Aby go zaktualizować|usuń osobę z shortlisty i dodaj ją ponownie/);
    assert.ok((await remove('owner', on, (await active(on))[0].id)).saved);
    assert.deepEqual(await active(on), []);
  });
});
