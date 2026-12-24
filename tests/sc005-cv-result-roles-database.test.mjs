// SC-005 + SC-006 (docs/ROADMAP.md R0, issue #613, część 1 bez klucza AI): cała droga klienta
// „wgranie CV → analiza AI → wynik na ekranie → przegląd człowieka → krótka lista" dla ról
// zarządzający (owner), rekruter i tylko odczyt (viewer). Natywny PostgreSQL 16/17, pełny łańcuch
// migracji, dwie fikcyjne firmy.
//
// Prawdziwy kod aplikacji: akcje serwera CV i analizy, strony CV i analizy (ładowanie danych
// i formularze), strażnik companyAccess, wysyłka zadania z podpisem, pracownik analizy
// (runScreeningAttempt + callOpenAiResponses + walidacja odpowiedzi), ładowanie i eksport raportu.
// Podmienione są tylko: Next (link, przekierowania, cache), klient Data API (niżej: tłumaczy
// wywołania na SQL pod rolą zalogowanego użytkownika, więc uprawnienia i RLS wykonuje baza),
// sieć (globalny fetch) i odpowiedź OpenAI. Pętla funkcji brzegowej (supabase/functions) działa
// pod Deno, więc jej wywołania SQL są tu powtórzone; bramka AI (domyślnie wyłączona) NOT RUN.
//
// Krótka lista nie ma dziś w aplikacji akcji ani przycisku, więc te kroki idą wprost przez
// funkcje bazy. Dane wyłącznie fikcyjne. Przejście na Preview z prawdziwym AI: NOT RUN.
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
import { bootMigrationDatabase, seedSyntheticPolicy } from './helpers/sc19-migration-fixture.mjs';
import { setupRankingDatabase, users } from './helpers/screening-ranking-fixture.mjs';
import { runScreeningAttempt, callOpenAiResponses } from '../lib/screening-worker.ts';
import { screeningClaimRpcName } from '../lib/screening-claim-route.ts';
import { prepareScreening } from '../lib/screening.ts';
import { screeningEvidenceAiContract, screeningAiContract } from '../lib/screening-ai.ts';
import { verifyScreeningDispatch, parseScreeningDispatchAttempt } from '../lib/screening-hmac.ts';
import { loadScreeningContext } from '../lib/screening-flow.ts';
import { loadScreeningReport } from '../lib/screening-report-source.ts';
import { exportScreeningReport } from '../lib/screening-report-export.ts';
import { exportCandidateReport } from '../lib/candidate-report-export.ts';
import { loadCandidateIndividualQuestions } from '../lib/individual-questions.ts';
import { fallbackGapQuestion } from '../lib/gap-question.ts';

const ROLES = ['owner', 'recruiter', 'viewer', 'otherOwner', 'outsider', 'anon'];
// Macierz z migracji: private.has_company_access(firma) = właściciel lub dowolny członek;
// has_company_access(firma, true) = właściciel lub rekruter. W aplikacji companyAccess().canEdit.
const WRITE = { owner: true, recruiter: true, viewer: false, otherOwner: false, outsider: false, anon: false };
const READ = { owner: true, recruiter: true, viewer: true, otherOwner: false, outsider: false, anon: false };
const EXPECTED = {
  'zobacz CV (strona CV)': READ,
  'dodaj CV': WRITE,
  'popraw anonimizacje': WRITE,
  'zatwierdz CV': WRITE,
  'uruchom analize': WRITE,
  'ponow analize': WRITE,
  'zobacz wynik (strona analizy)': READ,
  'zweryfikuj wiersz': WRITE,
  'zatwierdz analize': WRITE,
  'dodaj do krotkiej listy': WRITE,
  'usun z krotkiej listy': WRITE,
  'zobacz ranking i liste': READ,
  'raport i CSV': READ,
};

const PEOPLE = {
  owner: { first_name: 'Zofia', last_name: 'Przykladowa', email: 'zofia.przykladowa@example.invalid', phone: '+48 600 100 200' },
  recruiter: { first_name: 'Marek', last_name: 'Zmyslony', email: 'marek.zmyslony@example.invalid', phone: '+48 600 300 400' },
  retry: { first_name: 'Olga', last_name: 'Fikcyjna', email: 'olga.fikcyjna@example.invalid', phone: '+48 600 500 600' },
  foreign: { first_name: 'Piotr', last_name: 'Obcy', email: 'piotr.obcy@example.invalid', phone: '+48 600 700 800' },
};
const Q_TASK = 'Prowadziłem analizy sprzedaży w SQL.';
const Q_KPI = 'Raporty oddawałem w terminie co tydzień.';
const Q_EXTRA = 'Układałem harmonogram raportów.';
const FABRICATED = 'Kierowałem zespołem dwudziestu analityków.';
const FABRICATED_CLAIM = 'Kandydat przez lata kierował działem analiz.';
const FABRICATED_GAP = 'Nie wiadomo, jak długo kandydat kierował działem analiz.';
const FABRICATED_QUESTION = 'Jak duży był dział analiz, którym Pan/Pani kierował?';
const rawCv = p => [`${p.first_name} ${p.last_name}`, `E-mail: ${p.email}`, `Telefon: ${p.phone}`, Q_TASK, Q_KPI, Q_EXTRA].join('\n');
const secrets = p => [p.first_name, p.last_name, p.email, p.phone, p.phone.replace(/\D/g, '').slice(2)];

// ---------------------------------------------------------------- prawdziwe pliki aplikacji
class Redirect extends Error { constructor(to) { super(`redirect ${to}`); this.to = to; } }
class NotFound extends Error { constructor() { super('not found'); } }
const root = fileURLToPath(new URL('../', import.meta.url));
let currentClient;
const mocks = {
  'next/link': { __esModule: true, default: ({ children, href, ...rest }) => React.createElement('a', { href, ...rest }, children) },
  'next/navigation': {
    notFound: () => { throw new NotFound(); },
    redirect: to => { throw new Redirect(to); },
    unstable_rethrow: error => { if (error instanceof Redirect || error instanceof NotFound) throw error; },
    useRouter: () => ({ refresh() {} }),
  },
  'next/cache': { revalidatePath: () => {} },
};
const cache = new Map();
function appModule(path) {
  if (cache.has(path)) return cache.get(path).exports;
  const mod = new Module(path);
  mod.filename = path;
  mod.paths = Module._nodeModulePaths(root);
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
const appFile = path => appModule(resolve(root, path));
const cvDir = 'app/dashboard/[companyId]/candidates/[candidateId]/cv';
const screeningDir = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/screening';

// ---------------------------------------------------------------- klient Data API na SQL
const ident = value => {
  assert.match(value, /^[a-z_][a-z_0-9]*$/, 'identyfikator SQL w teście');
  return `"${value}"`;
};
const bind = value => (value !== null && typeof value === 'object' ? JSON.stringify(value) : value);

// W dowodzie negatywnym kontrole działają w transakcji: punkt zapisu, żeby oczekiwana odmowa jej nie zerwała.
let inTransaction = false;

function dataApiClient(db, userId, reads = []) {
  const run = async (sql, values) => {
    if (inTransaction) await db.query('savepoint api_call');
    try { return { rows: (await db.query(sql, values)).rows, error: null }; }
    catch (error) {
      if (inTransaction) await db.query('rollback to savepoint api_call');
      return { rows: null, error: { code: error.code ?? 'TEST_ADAPTER_ERROR', message: error.message } };
    }
  };
  const builder = (name, args) => {
    const filters = []; const orders = [];
    let fields = null; let write = null; let offset = 0; let limit = 1000; let single = false;
    const chain = {
      select(value = '*') { fields = value === '*' ? '*' : value.split(',').map(item => ident(item.trim())).join(','); return this; },
      insert(row) { write = { kind: 'insert', row }; return this; },
      update(row) { write = { kind: 'update', row }; return this; },
      eq(key, value) { filters.push([key, value, false]); return this; },
      in(key, value) { filters.push([key, value, true]); return this; },
      is(key, value) { assert.equal(value, null); filters.push([key, null, null]); return this; },
      order(key, options) { orders.push(`${ident(key)}${options?.ascending === false ? ' desc' : ' asc'}`); return this; },
      limit(value) { limit = value; return this; },
      range(from, to) { offset = from; limit = to - from + 1; return this; },
      maybeSingle() { single = true; return this; },
      then(done, failed) { return execute().then(done, failed); },
    };
    async function execute() {
      const values = []; const p = value => { values.push(value); return `$${values.length}`; };
      const where = () => filters.length
        ? ` where ${filters.map(([key, value, many]) => (many === null ? `${ident(key)} is null` : many ? `${ident(key)} = any(${p(value)})` : `${ident(key)} = ${p(value)}`)).join(' and ')}`
        : '';
      if (write) {
        const columns = Object.keys(write.row);
        const sql = write.kind === 'insert'
          ? `insert into public.${ident(name)}(${columns.map(ident).join(',')}) values(${columns.map(c => p(bind(write.row[c]))).join(',')})`
          : `update public.${ident(name)} set ${columns.map(c => `${ident(c)} = ${p(bind(write.row[c]))}`).join(',')}${where()}`;
        const { rows, error } = await run(`${sql}${fields ? ` returning ${fields}` : ''}`, values);
        return { data: error ? null : single ? (rows[0] ?? null) : rows, error };
      }
      if (args) {
        const meta = (await db.query(`select p.proretset, p.prorettype::regtype::text type from pg_proc p
          where p.pronamespace='public'::regnamespace and p.proname=$1`, [name])).rows[0];
        const call = `public.${ident(name)}(${Object.entries(args).map(([key, value]) => `${ident(key)} => ${p(bind(value))}`).join(',')})`;
        if (meta && !meta.proretset && meta.type !== 'record') {
          const { rows, error } = await run(`select ${call} as value`, values);
          return { data: error ? null : rows[0].value, error };
        }
        const sql = `select row_to_json(r) as row from (select ${fields ?? '*'} from ${call}${where()}${orders.length ? ` order by ${orders.join(',')}` : ''} limit ${p(limit)} offset ${p(offset)}) r`;
        const { rows, error } = await run(sql, values);
        return { data: error ? null : rows.map(item => item.row), error };
      }
      const sql = `select row_to_json(r) as row from (select ${fields ?? '*'} from public.${ident(name)}${where()}${orders.length ? ` order by ${orders.join(',')}` : ''} limit ${p(limit)} offset ${p(offset)}) r`;
      const { rows, error } = await run(sql, values);
      const data = error ? null : rows.map(item => item.row);
      if (!error) reads.push({ table: name, rows: data });
      return { data: error ? null : single ? (data[0] ?? null) : data, error };
    }
    return chain;
  };
  return {
    auth: { async getUser() { return { data: { user: userId ? { id: userId } : null }, error: null }; } },
    from: table => builder(table),
    rpc: (name, args = {}) => builder(name, args),
  };
}

// ---------------------------------------------------------------- test
test('SC-005 + SC-006: CV → analiza (atrapa OpenAI) → wynik na ekranie → przegląd, role na pełnym łańcuchu migracji', async t => {
  const env = await bootMigrationDatabase(t);
  const { db } = env;
  const h = await setupRankingDatabase(db, { throughMigration: null });
  await seedSyntheticPolicy(db);

  const envBefore = { ...process.env };
  const realFetch = globalThis.fetch;
  Object.assign(process.env, {
    SCREENING_AI_ENABLED: 'true',
    SCREENING_WORKER_URL: 'https://worker.fixture.invalid/screening-worker',
    SCREENING_WORKER_DISPATCH_SECRET: 'synthetic-dispatch-secret-for-test-only-000000',
  });
  const dispatched = [];
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), process.env.SCREENING_WORKER_URL, 'żadnych innych połączeń sieciowych');
    const verified = verifyScreeningDispatch({
      secret: process.env.SCREENING_WORKER_DISPATCH_SECRET, body: init.body,
      timestamp: init.headers['x-skillcheck-timestamp'], signature: init.headers['x-skillcheck-signature'],
    });
    assert.deepEqual(verified, { ok: true });
    dispatched.push(parseScreeningDispatchAttempt(init.body));
    return new Response(null, { status: 202 });
  };
  t.after(() => {
    globalThis.fetch = realFetch;
    for (const key of ['SCREENING_AI_ENABLED', 'SCREENING_WORKER_URL', 'SCREENING_WORKER_DISPATCH_SECRET']) {
      if (envBefore[key] === undefined) delete process.env[key]; else process.env[key] = envBefore[key];
    }
  });

  const idOf = role => (role === 'anon' ? null : users[role]);
  /** Ustawia rolę w bazie i klienta, którego dostanie kod aplikacji. */
  const as = async (role, reads) => {
    await h.asUser(idOf(role), role === 'anon' ? 'anon' : 'authenticated');
    currentClient = dataApiClient(db, idOf(role), reads);
    return currentClient;
  };
  const admin = async (sql, args = []) => { await h.asAdmin(); return (await db.query(sql, args)).rows; };

  // Firma A: owner + rekruter + tylko odczyt. Firma B: własny owner i własne dane.
  const setupCompany = async (ownerId, name) => {
    await h.asUser(ownerId);
    const companyId = (await db.query('select public.create_company($1) as id', [name])).rows[0].id;
    const position = await h.insert('positions', { company_id: companyId, title: 'Analityk', tasks: ['Analizy sprzedaży w SQL'],
      kpis: ['Terminowość raportów'], required_competencies: ['Zarządzanie zespołem'], status: 'active' });
    const recruitment = await h.insert('recruitments', { company_id: companyId, position_id: position.id, name: `Rekrutacja ${name}`, status: 'open' });
    await h.asAdmin();
    await db.query('select private.sc19_grant_paid($1,$2)', [companyId, `synthetic-sc005-${companyId}`]);
    await db.query('update private.sc19_balances set available=50 where company_id=$1', [companyId]);
    return { ownerId, companyId, position, recruitment };
  };
  const companyA = await setupCompany(users.owner, 'Fikcyjna A');
  const companyB = await setupCompany(users.otherOwner, 'Fikcyjna B');
  await h.asUser(users.owner);
  for (const role of ['recruiter', 'viewer']) await h.insert('company_members', { company_id: companyA.companyId, user_id: users[role], role });
  const addPerson = async (company, person) => {
    await h.asUser(company.ownerId);
    const candidate = await h.insert('candidates', { company_id: company.companyId, ...person });
    const application = await h.insert('applications', { company_id: company.companyId, recruitment_id: company.recruitment.id, candidate_id: candidate.id });
    const route = { companyId: company.companyId, recruitmentId: company.recruitment.id, applicationId: application.id };
    return { ...company, person, candidate, application, route };
  };
  const people = {
    owner: await addPerson(companyA, PEOPLE.owner),
    recruiter: await addPerson(companyA, PEOPLE.recruiter),
    retry: await addPerson(companyA, PEOPLE.retry),
    foreign: await addPerson(companyB, PEOPLE.foreign),
  };

  // ---------- odczyt stanu (jako administrator bazy)
  const state = async () => JSON.stringify(await admin(`select
    (select coalesce(json_agg(t order by t.id),'[]') from public.candidate_documents t) documents,
    (select coalesce(json_agg(t order by t.id),'[]') from public.screening_analysis_versions t) analyses,
    (select coalesce(json_agg(t order by t.id),'[]') from public.screening_analysis_attempts t) attempts,
    (select coalesce(json_agg(t order by t.id),'[]') from public.screening_criterion_results t) results,
    (select coalesce(json_agg(t order by t.id),'[]') from public.screening_result_reviews t) reviews,
    (select coalesce(json_agg(t order by t.id),'[]') from public.recruitment_shortlist_entries t) shortlist`));
  const document = async who => (await admin('select * from public.candidate_documents where candidate_id=$1 order by created_at desc, id desc limit 1', [who.candidate.id]))[0];
  const latest = async who => (await admin('select * from public.screening_analysis_versions where application_id=$1 order by analysis_version desc limit 1', [who.application.id]))[0];
  const rows = async analysisId => admin('select * from public.screening_criterion_results where analysis_id=$1 order by criterion_order', [analysisId]);

  // ---------- macierz ról
  const matrix = {};
  const note = (action, role, allowed) => {
    matrix[action] ??= {};
    if (role in matrix[action]) assert.equal(matrix[action][role], allowed, `${action}: ${role} zachowuje się różnie`);
    matrix[action][role] = allowed;
  };
  /** Akcja serwera odmówiła: komunikat o braku uprawnień, 404 albo logowanie. Inny błąd to błąd. */
  const appRefused = async call => {
    try {
      const result = await call();
      assert.match(result?.error ?? '', /tylko do odczytu|Nie masz uprawnień/, `akcja nie odmówiła: ${JSON.stringify(result)}`);
    } catch (error) {
      if (!(error instanceof NotFound) && !(error instanceof Redirect && error.to === '/login')) throw error;
    }
  };
  /** Baza odmówiła: błąd 42501 / PT404 (strażnik usuwania danych) albo brak skutku (false / 0 wierszy pod RLS). */
  const dbRefused = async call => {
    try {
      const result = await call();
      assert.ok(result.rowCount === 0 || result.rows[0]?.value === false, `baza nie odmówiła: ${JSON.stringify(result.rows)}`);
    } catch (error) { if (!['42501', 'PT404'].includes(error.code)) throw error; }
  };
  /** Każda rola bez prawa zapisu próbuje obu warstw; nic nie może się zmienić. */
  const refusedForNonWriters = async (action, { app, sql }, roles = ROLES.filter(role => !WRITE[role])) => {
    for (const role of roles) {
      const before = await state();
      const sent = dispatched.length;
      if (app) { await as(role); await appRefused(app); }
      if (sql) { await as(role); await dbRefused(sql); }
      assert.equal(await state(), before, `${action}: ${role} zmienił dane`);
      assert.equal(dispatched.length, sent, `${action}: ${role} wysłał zadanie`);
      note(action, role, false);
    }
  };

  // ---------- atrapa OpenAI i pracownik analizy
  const providerBodies = [];
  const answer = (overrides = {}) => payload => ({ criteria: payload.criteria.map(criterion => ({
    criterion_id: criterion.id,
    ...{
      'task:1': { verdict: 'supported', evidence_quotes: [Q_TASK], explanation: 'CV opisuje analizy w SQL.' },
      'kpi:1': { verdict: 'partial', evidence_quotes: [Q_KPI], explanation: 'CV mówi o terminach raportów.' },
      'competency:1': { verdict: 'missing', evidence_quotes: [], explanation: 'CV nie opisuje kierowania zespołem.' },
    }[criterion.id],
    missing_info: 'Zakres do potwierdzenia.', suggested_question: 'Proszę podać przykład.',
    ...overrides[criterion.id],
  })) });
  const workerStore = {
    async claim(id) {
      await h.asWorker();
      const version = (await db.query('select public.screening_attempt_result_schema_version($1) v', [id])).rows[0].v;
      return (await db.query(`select * from public.${screeningClaimRpcName(version)}($1)`, [id])).rows[0] ?? null;
    },
    async complete(input) {
      const evidence = input.findings.some(item => 'verdict' in item);
      await h.asWorker();
      return (await db.query(`select public.${evidence ? 'complete_screening_evidence' : 'complete_screening_analysis'}($1,$2,$3,$4,$5::jsonb) as id`,
        [input.attemptId, input.leaseToken, input.inputFingerprint, input.analysisContractHash, JSON.stringify(input.findings)])).rows[0].id;
    },
    async fail(input) {
      await h.asWorker();
      return (await db.query('select public.fail_screening_attempt($1,$2,$3,$4,$5,$6) as id',
        [input.attemptId, input.leaseToken, input.inputFingerprint, input.analysisContractHash, input.errorCode, input.errorMessage])).rows[0].id;
    },
  };
  const work = (attemptId, reply = answer(), status = 200) => runScreeningAttempt(attemptId, {
    enabled: true, store: workerStore, sleep: async () => {}, log: () => {},
    callOpenAi: request => callOpenAiResponses('synthetic-key-not-real', request, async (url, init) => {
      assert.equal(url, 'https://api.openai.com/v1/responses');
      providerBodies.push(init.body);
      const payload = JSON.parse(JSON.parse(init.body).input[1].content);
      return new Response(JSON.stringify({ status: 'completed', id: 'resp_synthetic', output_text: JSON.stringify(reply(payload)) }), { status });
    }),
  });

  // ---------- akcje aplikacji
  const cv = () => appFile(`${cvDir}/actions.ts`);
  const screening = () => appFile(`${screeningDir}/actions.ts`);
  const form = fields => { const data = new FormData(); for (const [key, value] of Object.entries(fields)) data.append(key, value); return data; };
  const cvForm = person => form({ cv_file: new File([rawCv(person)], 'cv-fikcyjne.txt', { type: 'text/plain' }) });
  const render = async (file, params, searchParams = {}) => {
    const Page = appFile(file).default;
    return renderToStaticMarkup(await Page({ params: Promise.resolve(params), searchParams: Promise.resolve(searchParams) }));
  };
  const cvPage = who => render(`${cvDir}/page.tsx`, { companyId: who.companyId, candidateId: who.candidate.id });
  const screeningPage = who => render(`${screeningDir}/page.tsx`, who.route);
  const rowForm = (row, fields) => form({ updatedAt: row.updated_at_text, ...fields });
  const rowWithStamp = async (analysisId, criterionId, role) => {
    const client = await as(role);
    const result = await client.from('screening_criterion_results').select('*').eq('analysis_id', analysisId).eq('criterion_id', criterionId).maybeSingle();
    return { ...result.data, updated_at_text: result.data.updated_at ?? '' };
  };

  /** Droga od wgrania CV do zleconej analizy; przed każdym krokiem próbują role bez zapisu. */
  const uploadToAnalysis = async (who, actor) => {
    const { companyId } = who; const candidateId = who.candidate.id;

    await refusedForNonWriters('dodaj CV', {
      app: () => cv().addCv(companyId, candidateId, {}, cvForm(who.person)),
      sql: () => db.query('insert into public.candidate_documents(company_id,candidate_id,source_text,redacted_text) values($1,$2,$3,$3)', [companyId, candidateId, 'Obcy tekst']),
    });
    await as(actor);
    assert.deepEqual(await cv().addCv(companyId, candidateId, {}, cvForm(who.person)), { saved: true });
    note('dodaj CV', actor, true);
    let doc = await document(who);
    assert.equal(doc.status, 'draft');
    for (const secret of secrets(who.person)) assert.ok(!doc.redacted_text.includes(secret), `anonimizacja zostawiła: ${secret}`);

    await refusedForNonWriters('popraw anonimizacje', {
      app: () => cv().editCv(companyId, candidateId, doc.id, doc.version, {}, form({ redacted_text: 'Podmieniony tekst' })),
      sql: () => db.query('update public.candidate_documents set redacted_text=$2 where id=$1', [doc.id, 'Podmieniony tekst']),
    });
    await as(actor);
    const corrected = `${doc.redacted_text}\nWersja sprawdzona.`;
    assert.deepEqual(await cv().editCv(companyId, candidateId, doc.id, doc.version, {}, form({ redacted_text: corrected })), { saved: true });
    note('popraw anonimizacje', actor, true);
    doc = await document(who);
    assert.equal(doc.redacted_text, corrected);

    // Przed zatwierdzeniem CV analiza nie startuje i nic nie wychodzi.
    await as(actor);
    const early = await screening().startAnalysis(who.route, {}, form({ requestId: randomUUID() }));
    assert.match(early.error, /zatwierdzenia anonimizacji/);

    await refusedForNonWriters('zatwierdz CV', {
      app: () => cv().reviewCv(companyId, candidateId, doc.id, doc.version, {}, form({ confirmed: 'on' })),
      sql: () => db.query('select public.review_candidate_document($1,$2) as value', [doc.id, doc.version]),
    });
    await as(actor);
    assert.deepEqual(await cv().reviewCv(companyId, candidateId, doc.id, doc.version, {}, form({ confirmed: 'on' })), { saved: true });
    note('zatwierdz CV', actor, true);
    doc = await document(who);
    assert.equal(doc.status, 'reviewed');
    assert.equal(doc.reviewed_by, users[actor]);

    const client = await as(actor);
    const { fingerprint } = prepareScreening(await loadScreeningContext(client, who.route));
    const contract = screeningEvidenceAiContract;
    await refusedForNonWriters('uruchom analize', {
      app: () => screening().startAnalysis(who.route, {}, form({ requestId: randomUUID() })),
      sql: () => db.query('select * from public.start_screening_analysis($1,$2,$3,$4,$5,$6,$7,$8,$9,false)',
        [who.application.id, fingerprint, contract.payload_schema_version, contract.result_schema_version, contract.prompt_version,
          contract.provider, contract.model, contract.model_revision, randomUUID()]),
    });
    await as(actor);
    const sent = dispatched.length;
    const started = await screening().startAnalysis(who.route, {}, form({ requestId: randomUUID() }));
    assert.match(started.message ?? '', /Zlecono analizę/, JSON.stringify(started));
    assert.equal(dispatched.length, sent + 1);
    note('uruchom analize', actor, true);
    return { doc, attemptId: dispatched.at(-1) };
  };

  /** Przegląd człowieka i krótka lista na ukończonej analizie. */
  const reviewAndShortlist = async (who, actor) => {
    const analysis = await latest(who);
    let row = await rowWithStamp(analysis.id, 'task:1', actor);
    await refusedForNonWriters('zweryfikuj wiersz', {
      app: () => screening().reviewEvidenceRow(who.route, analysis.id, row.id, {}, rowForm(row, { intent: 'accepted' })),
      sql: () => db.query('select public.review_screening_evidence_row($1,$2,$3,$4,$5) as value',
        [who.companyId, analysis.id, row.id, row.updated_at, 'accepted']),
    });
    // Nikt, także właściciel, nie dopisze człowiekiem cytatu, którego nie ma w CV.
    await as(actor);
    const invented = await screening().reviewEvidenceRow(who.route, analysis.id, row.id, {},
      rowForm(row, { intent: 'edited', verdict: 'supported', quote: FABRICATED }));
    assert.match(invented.error, /cytat musi być sprawdzalny/);
    await as(actor);
    await assert.rejects(db.query('select public.review_screening_evidence_row($1,$2,$3,$4,$5,null,$6,null,null,$7::jsonb)',
      [who.companyId, analysis.id, row.id, row.updated_at, 'edited', 'supported', JSON.stringify([{ start: 0, end: FABRICATED.length, quote: FABRICATED }])]),
    error => error.code === '22023');

    // Zatwierdzenie całości przed sprawdzeniem wierszy jest odrzucone.
    await as(actor);
    const tooEarly = await screening().reviewAnalysis(who.route, analysis.id, {},
      form({ reviewVersion: String(analysis.latest_review_version), disposition: 'approved', confirmed: 'on' }));
    assert.match(tooEarly.error, /sprawdź każdy wiersz/);

    for (const [criterion, fields] of [
      ['task:1', { intent: 'accepted' }],
      ['kpi:1', { intent: 'edited', verdict: 'supported', quote: Q_EXTRA, note: 'Korekta człowieka.' }],
      ['competency:1', { intent: 'accepted' }],
    ]) {
      row = await rowWithStamp(analysis.id, criterion, actor);
      await as(actor);
      const saved = await screening().reviewEvidenceRow(who.route, analysis.id, row.id, {}, rowForm(row, fields));
      assert.equal(saved.saved, true, `${criterion}: ${saved.error}`);
    }
    note('zweryfikuj wiersz', actor, true);
    const afterRows = await rows(analysis.id);
    assert.deepEqual(afterRows.map(r => r.human_status), ['accepted', 'edited', 'accepted']);
    assert.equal(afterRows[1].verdict, 'partial', 'oryginał AI bez zmian');
    assert.equal(afterRows[1].human_verdict, 'supported');
    assert.ok(afterRows.every(r => r.updated_by === users[actor]));

    const version = (await latest(who)).latest_review_version;
    await refusedForNonWriters('zatwierdz analize', {
      app: () => screening().reviewAnalysis(who.route, analysis.id, {}, form({ reviewVersion: String(version), disposition: 'approved', confirmed: 'on' })),
      sql: () => db.query('select public.review_screening_result($1,$2,$3,null) as value', [analysis.id, version, 'approved']),
    });
    await as(actor);
    const approved = await screening().reviewAnalysis(who.route, analysis.id, {},
      form({ reviewVersion: String(version), disposition: 'approved', confirmed: 'on' }));
    assert.equal(approved.saved, true, approved.error);
    note('zatwierdz analize', actor, true);

    await as(actor);
    const ranked = await h.row(who);
    // Wynik z macierzą dowodów (v2) nie daje punktów: nie ma miejsca ani sugestii, zostaje wybór ręczny.
    assert.equal(ranked.eligibility_reason, 'insufficient_evidence');
    assert.equal(ranked.rank, null);
    assert.equal(ranked.suggested_shortlist, false);
    await assert.rejects(h.add(who, 'suggested', ranked), error => error.code === '22023');
    await refusedForNonWriters('dodaj do krotkiej listy', { sql: () => h.add(who, 'manual', ranked).then(id => ({ rows: [{ id }] })) });
    await as(actor);
    const entryId = await h.add(who, 'manual', ranked);
    note('dodaj do krotkiej listy', actor, true);

    await refusedForNonWriters('usun z krotkiej listy', {
      sql: () => db.query('select public.remove_recruitment_shortlist_entry($1) as value', [entryId]),
    });
    await as(actor);
    await h.remove(entryId);
    note('usun z krotkiej listy', actor, true);
    await as(actor);
    await h.add(who, 'manual', await h.row(who));
  };

  await t.test('owner i rekruter: wgranie CV → analiza → przegląd → krótka lista; pozostali odbijają się na każdym kroku', async () => {
    for (const actor of ['owner', 'recruiter']) {
      const who = people[actor];
      const { doc, attemptId } = await uploadToAnalysis(who, actor);
      assert.equal((await work(attemptId)).status, 'completed');

      // Do modelu idzie wyłącznie zanonimizowany tekst i kryteria stanowiska.
      const body = providerBodies.at(-1);
      const request = JSON.parse(body);
      assert.equal(request.store, false);
      const payload = JSON.parse(request.input[1].content);
      assert.deepEqual(Object.keys(payload).sort(), ['criteria', 'cv_text', 'schema_version']);
      assert.equal(payload.cv_text, doc.redacted_text);
      for (const secret of [...secrets(who.person), who.candidate.id, who.application.id, who.companyId]) {
        assert.ok(!body.includes(secret), `do dostawcy wyszło: ${secret}`);
      }

      const analysis = await latest(who);
      assert.equal(analysis.execution_status, 'completed');
      const stored = await rows(analysis.id);
      assert.deepEqual(stored.map(r => r.verdict), ['supported', 'partial', 'missing']);
      for (const result of stored) {
        assert.ok(result.explanation?.length > 0, 'uzasadnienie');
        if (result.verdict === 'missing') { assert.deepEqual(result.evidence, []); continue; }
        assert.ok(result.evidence.length > 0, 'cytat');
        for (const e of result.evidence) assert.equal(analysis.input_cv_text_snapshot.slice(e.start, e.end), e.quote);
      }
      await reviewAndShortlist(who, actor);
    }
  });

  await t.test('ponowienie nieudanej analizy: tylko owner i rekruter', async () => {
    const who = people.retry;
    const { attemptId } = await uploadToAnalysis(who, 'owner');
    assert.equal((await work(attemptId, answer(), 400)).status, 'failed');
    for (const actor of ['owner', 'recruiter']) {
      const failed = await latest(who);
      assert.equal(failed.execution_status, 'failed');
      assert.deepEqual(await rows(failed.id), []);
      await refusedForNonWriters('ponow analize', {
        app: () => screening().retryAnalysis(who.route, failed.id, {}, form({ requestId: randomUUID() })),
        sql: () => db.query('select * from public.retry_screening_analysis($1,$2)', [failed.id, randomUUID()]),
      });
      await as(actor);
      const sent = dispatched.length;
      const again = await screening().retryAnalysis(who.route, failed.id, {}, form({ requestId: randomUUID() }));
      assert.match(again.message ?? '', /Zlecono analizę/, JSON.stringify(again));
      assert.equal(dispatched.length, sent + 1);
      note('ponow analize', actor, true);
      // Pierwsze ponowienie znów pada, żeby rekruter też miał co ponowić.
      assert.equal((await work(dispatched.at(-1), answer(), actor === 'owner' ? 400 : 200)).status, actor === 'owner' ? 'failed' : 'completed');
    }
  });

  await t.test('cytat spoza CV: nigdy nie trafia do wyniku (v2 obniża do „brak informacji", baza i stary format odrzucają całość)', async () => {
    const who = people.retry;
    // Nowa wersja analizy tego samego CV.
    const restart = async contract => {
      const client = await as('owner');
      const { fingerprint } = prepareScreening(await loadScreeningContext(client, who.route));
      return (await db.query('select * from public.start_screening_analysis($1,$2,$3,$4,$5,$6,$7,$8,$9,true)',
        [who.application.id, fingerprint, contract.payload_schema_version, contract.result_schema_version, contract.prompt_version,
          contract.provider, contract.model, contract.model_revision, randomUUID()])).rows[0];
    };
    // Obecny format (v2): odpowiedź NIE jest odrzucana w całości. Zmyślony cytat jest wyrzucany,
    // a wiersz bez żadnego prawdziwego cytatu dostaje werdykt „missing" i traci cały tekst AI
    // (wyjaśnienie, „czego brakuje", pytanie), który mógłby powtarzać niepotwierdzone twierdzenie;
    // zamiast pytania AI jest pytanie neutralne (SC-005b, SC-005c, lib/screening-evidence-schema.ts).
    const v2 = await restart(screeningEvidenceAiContract);
    assert.equal((await work(v2.attempt_id, answer({
      'task:1': { verdict: 'supported', evidence_quotes: [FABRICATED], explanation: FABRICATED_CLAIM,
        missing_info: FABRICATED_GAP, suggested_question: FABRICATED_QUESTION },
      'kpi:1': { verdict: 'supported', evidence_quotes: [FABRICATED, Q_KPI] },
    }))).status, 'completed');
    const stored = await rows(v2.analysis_id);
    assert.deepEqual(stored.map(r => r.verdict), ['missing', 'supported', 'missing']);
    assert.deepEqual(stored.map(r => r.evidence.map(e => e.quote)), [[], [Q_KPI], []]);
    assert.ok(!JSON.stringify(stored.map(r => r.evidence)).includes(FABRICATED));
    // Wiersz z choć jednym prawdziwym cytatem i wiersz, który model sam uznał za „missing", zostają bez zmian.
    assert.deepEqual(stored.map(r => r.explanation), [null, 'CV mówi o terminach raportów.', 'CV nie opisuje kierowania zespołem.']);
    const kept = ['Zakres do potwierdzenia.', 'Proszę podać przykład.'];
    assert.deepEqual(stored.map(r => [r.missing_info, r.suggested_question]), [[null, fallbackGapQuestion], kept, kept]);
    const noClaim = (value, where) => {
      for (const text of [FABRICATED, FABRICATED_CLAIM, FABRICATED_GAP, FABRICATED_QUESTION]) assert.ok(!value.includes(text), `${where}: ${text}`);
    };
    noClaim(await state(), 'baza');
    for (const role of ['owner', 'recruiter', 'viewer']) {
      await as(role);
      const html = await screeningPage(who);
      noClaim(html, `${role}: macierz`);
      const row = html.match(/<tr><th scope="row"><small>[^<]*task:1<\/small>.*?<\/tr>/s)?.[0];
      assert.ok(row, `${role}: wiersz task:1 na ekranie`);
      for (const text of ['Brak informacji', 'Nie znaleziono zweryfikowanych cytatów.', fallbackGapQuestion]) assert.ok(row.includes(text), `${role}: ${text}`);
      assert.ok(!row.includes('Wyjaśnienie AI'), `${role}: puste wyjaśnienie`);
      assert.ok(html.includes('CV mówi o terminach raportów.'));
    }
    // Pusty tekst wyjaśnienia przechodzi przez przegląd, raport i CSV.
    for (const { criterion_id: criterion } of stored) {
      const row = await rowWithStamp(v2.analysis_id, criterion, 'owner');
      await as('owner');
      const saved = await screening().reviewEvidenceRow(who.route, v2.analysis_id, row.id, {}, rowForm(row, { intent: 'accepted' }));
      assert.equal(saved.saved, true, `${criterion}: ${saved.error}`);
    }
    const version = (await latest(who)).latest_review_version;
    await as('owner');
    const approved = await screening().reviewAnalysis(who.route, v2.analysis_id, {},
      form({ reviewVersion: String(version), disposition: 'approved', confirmed: 'on' }));
    assert.equal(approved.saved, true, approved.error);
    const client = await as('owner');
    const report = await loadScreeningReport(client, who.companyId, who.recruitment.id, '5');
    const reported = report.applications.find(a => a.ranking.application_id === who.application.id).criteria;
    assert.deepEqual(reported.map(c => [c.matrixVerdict, c.explanation]), stored.map(r => [r.verdict, r.explanation]));
    const csv = await exportScreeningReport(client, who.companyId, who.recruitment.id, '5');
    assert.equal(csv.status, 200);
    const csvText = await csv.text();
    assert.ok(csvText.includes(v2.analysis_id));
    noClaim(csvText, 'CSV rekrutacji');
    // Przygotowanie do rozmowy, raport kandydata, jego CSV i pytania indywidualne: neutralne pytanie
    // przy wymaganiu bez prawdziwego cytatu, a tekst AI przy wierszu, który model sam uznał za „missing".
    const interview = await render('app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/interview/page.tsx', who.route);
    const candidateReport = await render('app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/report/page.tsx', who.route);
    const candidateCsv = await exportCandidateReport(client, who.route);
    assert.equal(candidateCsv.status, 200);
    for (const [where, content] of [['rozmowa', interview], ['raport kandydata', candidateReport], ['CSV kandydata', await candidateCsv.text()]]) {
      noClaim(content, where);
      for (const text of [fallbackGapQuestion, ...kept]) assert.ok(content.includes(text), `${where}: ${text}`);
    }
    // Pytania indywidualne wymagają krótkiej listy; po sprawdzeniu wpis znika.
    await as('owner');
    const entryId = await h.add(who, 'manual', await h.row(who));
    const individual = await loadCandidateIndividualQuestions(await as('owner'), { ...who.route, canEdit: true, flag: 'true' });
    assert.equal(individual.status, 'ready');
    assert.deepEqual(individual.questions.map(q => [q.requirement, q.question, q.missingInfo]), [
      ['Analizy sprzedaży w SQL', fallbackGapQuestion, null],
      ['Zarządzanie zespołem', 'Proszę podać przykład.', 'Zakres do potwierdzenia.'],
    ]);
    await h.remove(entryId);
    // Stan obecny, nie wymaganie: uzasadnienie tekstowe nie jest obowiązkowe; obowiązkowy jest cytat.
    const bare = await restart(screeningEvidenceAiContract);
    assert.equal((await work(bare.attempt_id, answer({ 'task:1': { explanation: '' } }))).status, 'completed');
    assert.equal((await rows(bare.analysis_id))[0].explanation, null);

    // Baza odrzuca zmyślony cytat nawet od pracownika analizy i nie zapisuje nic.
    const direct = await restart(screeningEvidenceAiContract);
    const claim = await workerStore.claim(direct.attempt_id);
    await assert.rejects(workerStore.complete({
      attemptId: direct.attempt_id, leaseToken: claim.lease_token, inputFingerprint: claim.input_fingerprint,
      analysisContractHash: claim.analysis_contract_hash,
      findings: claim.criteria_snapshot.map(c => ({ criterion_id: c.id, verdict: 'supported', explanation: 'x',
        evidence: [{ start: 0, end: FABRICATED.length, quote: FABRICATED, document_id: claim.candidate_document_id }] })),
    }), error => error.code === '22023');
    assert.deepEqual(await rows(direct.analysis_id), []);
    await workerStore.fail({ attemptId: direct.attempt_id, leaseToken: claim.lease_token, inputFingerprint: claim.input_fingerprint,
      analysisContractHash: claim.analysis_contract_hash, errorCode: 'worker_internal_error', errorMessage: 'Test.' });

    // Starszy format (v1, pracownik nadal go obsługuje): cała odpowiedź odrzucona, brak wyniku.
    const v1 = await restart(screeningAiContract);
    const outcome = await work(v1.attempt_id, payload => ({ criteria: payload.criteria.map(c => ({
      criterion_id: c.id, rating: 'meets', evidence_quotes: [FABRICATED], explanation: 'x' })) }));
    assert.deepEqual(outcome, { status: 'failed', code: 'openai_invalid_output' });
    assert.deepEqual(await rows(v1.analysis_id), []);
    assert.equal((await admin('select execution_status from public.screening_analysis_versions where id=$1', [v1.analysis_id]))[0].execution_status, 'failed');
  });

  // ---------- odczyt
  /** Wszystko, co rola może zobaczyć o zgłoszeniu: tabele, strony, ranking, lista, raport, CSV. */
  const assertSeesNothing = async (role, who) => {
    const analysis = await latest(who);
    for (const [table, column, value] of [
      ['candidates', 'id', who.candidate.id], ['candidate_documents', 'candidate_id', who.candidate.id],
      ['applications', 'id', who.application.id], ['screening_analysis_versions', 'application_id', who.application.id],
      ['screening_analysis_attempts', 'company_id', who.companyId], ['screening_criterion_results', 'company_id', who.companyId],
      ['screening_result_reviews', 'company_id', who.companyId], ['screening_criterion_review_history', 'company_id', who.companyId],
      ['recruitment_shortlist_entries', 'company_id', who.companyId],
    ]) {
      const client = await as(role);
      const result = await client.from(table).select('*').eq(column, value);
      if (result.error) assert.equal(result.error.code, '42501', `${role} ${table}: ${result.error.message}`);
      else assert.equal(result.data.length, 0, `${role} widzi ${table}`);
    }
    const denied = error => error instanceof NotFound || (role === 'anon' && error instanceof Redirect && error.to === '/login');
    await as(role); await assert.rejects(cvPage(who), denied, `${role} strona CV`);
    await as(role); await assert.rejects(screeningPage(who), denied, `${role} strona analizy`);
    for (const sql of ['select * from public.get_screening_ranking($1,null)', 'select * from public.get_recruitment_shortlist($1,true)']) {
      await as(role);
      await assert.rejects(db.query(sql, [who.recruitment.id]), error => error.code === '42501', `${role} ${sql}`);
    }
    const client = await as(role);
    await assert.rejects(loadScreeningReport(client, who.companyId, who.recruitment.id, '5'),
      error => error.code === (role === 'anon' ? 'unauthenticated' : 'not_found'), `${role} raport`);
    const csv = await exportScreeningReport(client, who.companyId, who.recruitment.id, '5');
    assert.equal(csv.status, role === 'anon' ? 401 : 404, `${role} CSV`);
    assert.ok(!(await csv.text()).includes(analysis.id));
  };

  await t.test('owner, rekruter i tylko odczyt dostają ten sam wynik z tego samego kodu strony', async () => {
    for (const who of [people.owner, people.recruiter]) {
      const seen = {};
      for (const role of ['owner', 'recruiter', 'viewer']) {
        const reads = [];
        await as(role, reads);
        const html = await screeningPage(who);
        // Dane, które strona sama wczytała (bez firmy i członkostwa, które zależą od roli).
        const data = reads.filter(r => !['companies', 'company_members'].includes(r.table))
          .map(r => JSON.stringify(r)).sort();
        const section = html.match(/<section aria-label="Macierz dowodów">.*?<\/section>/s)?.[0];
        assert.ok(section, 'macierz na ekranie');
        const content = section.replace(/<form.*?<\/form>/gs, '').replace(/Autor: (Ty|Inna osoba z zespołu)/g, 'Autor: X');
        note('zobacz wynik (strona analizy)', role, true);

        await as(role);
        const cvHtml = await cvPage(who);
        note('zobacz CV (strona CV)', role, true);

        const client = await as(role);
        const report = await loadScreeningReport(client, who.companyId, who.recruitment.id, '5');
        const ranking = (await db.query('select * from public.get_screening_ranking($1,null)', [who.recruitment.id])).rows;
        const shortlist = (await db.query('select * from public.get_recruitment_shortlist($1,false)', [who.recruitment.id])).rows;
        note('zobacz ranking i liste', role, true);
        const csv = await exportScreeningReport(client, who.companyId, who.recruitment.id, '5');
        assert.equal(csv.status, 200);
        note('raport i CSV', role, true);
        seen[role] = { html, cvHtml, data, content, report: { ...report, generatedAt: null }, ranking, shortlist };
      }
      for (const role of ['recruiter', 'viewer']) {
        for (const key of ['data', 'content', 'report', 'ranking', 'shortlist']) assert.deepEqual(seen[role][key], seen.owner[key], `${role}: ${key}`);
      }
      // Na ekranie: cytaty, werdykty, wyjaśnienia i decyzja człowieka.
      for (const text of [Q_TASK, Q_EXTRA, 'Potwierdzone', 'Brak informacji', 'CV opisuje analizy w SQL.', 'Zaakceptowane', 'Skorygowane', 'Korekta człowieka.']) {
        assert.ok(seen.viewer.content.includes(text), text);
      }
      const item = seen.viewer.report.applications.find(a => a.ranking.application_id === who.application.id);
      assert.deepEqual(item.criteria.map(c => c.matrixVerdict), ['supported', 'supported', 'missing']);
      assert.equal(item.shortlist.source, 'manual');

      // Formularze edycji: są dla piszących, nie ma ich dla „tylko odczyt".
      for (const role of ['owner', 'recruiter']) {
        assert.match(seen[role].html, /value="accepted"|value="rejected"/);
        assert.match(seen[role].html, /Przegląd całej analizy/);
        assert.match(seen[role].cvHtml, /Dodaj tekst CV/);
      }
      assert.match(seen.viewer.html, /Masz dostęp tylko do odczytu/);
      for (const html of [seen.viewer.html, seen.viewer.cvHtml]) assert.doesNotMatch(html, /<form|<textarea|<input|<select/);
      assert.deepEqual(seen.viewer.html.match(/<button[^>]*>.*?<\/button>/g), ['<button type="button">Odśwież stan</button>']);
      // Stan obecny: „tylko odczyt" widzi też oryginalny tekst CV z danymi osobowymi.
      assert.ok(seen.viewer.cvHtml.includes(who.person.email));
    }
  });

  await t.test('wynik i przegląd zmienia się tylko przez funkcje: bez zapisu wprost i bez funkcji pracownika', async () => {
    const analysis = await latest(people.owner);
    const denied = error => error.code === '42501';
    for (const role of ['owner', 'recruiter', 'viewer', 'otherOwner', 'outsider', 'anon']) {
      for (const [sql, args] of [
        ["update public.screening_criterion_results set explanation='x' where analysis_id=$1", [analysis.id]],
        ['delete from public.screening_criterion_results where analysis_id=$1', [analysis.id]],
        ["update public.screening_analysis_versions set execution_status='failed' where id=$1", [analysis.id]],
        ['delete from public.screening_result_reviews where analysis_id=$1', [analysis.id]],
        ['delete from public.recruitment_shortlist_entries where company_id=$1', [people.owner.companyId]],
        ['select public.claim_screening_attempt_v2($1)', [randomUUID()]],
        ["select public.complete_screening_evidence($1,'a','b','c','[]'::jsonb)", [randomUUID()]],
      ]) {
        await as(role);
        await assert.rejects(db.query(sql, args), denied, `${role}: ${sql}`);
      }
    }
  });

  await t.test('inna firma, osoba spoza firm i niezalogowany nie widzą nic (i odwrotnie firma A nie widzi firmy B)', async () => {
    const foreign = people.foreign;
    const { attemptId } = await (async () => {
      await as('otherOwner');
      assert.deepEqual(await cv().addCv(foreign.companyId, foreign.candidate.id, {}, cvForm(foreign.person)), { saved: true });
      const doc = await document(foreign);
      await as('otherOwner');
      assert.deepEqual(await cv().reviewCv(foreign.companyId, foreign.candidate.id, doc.id, doc.version, {}, form({ confirmed: 'on' })), { saved: true });
      await as('otherOwner');
      const started = await screening().startAnalysis(foreign.route, {}, form({ requestId: randomUUID() }));
      assert.equal(started.saved, true, started.error);
      return { attemptId: dispatched.at(-1) };
    })();
    assert.equal((await work(attemptId)).status, 'completed');
    await as('otherOwner');
    assert.ok((await screeningPage(foreign)).includes(Q_TASK), 'firma B widzi swoje');

    for (const role of ['otherOwner', 'outsider', 'anon']) {
      await assertSeesNothing(role, people.owner);
      for (const action of ['zobacz CV (strona CV)', 'zobacz wynik (strona analizy)', 'zobacz ranking i liste', 'raport i CSV']) note(action, role, false);
    }
    for (const role of ['owner', 'recruiter', 'viewer']) await assertSeesNothing(role, foreign);
  });

  await t.test('macierz ról z faktycznych prób zgadza się z migracjami', () => {
    assert.deepEqual(matrix, EXPECTED);
  });

  await t.test('dowód negatywny: kontrole wywalają się, gdy dostęp jest błędnie nadany (transakcja wycofana)', async () => {
    const who = people.owner;
    const failsInside = async (grant, check, expected) => {
      await h.asAdmin();
      await db.query('begin');
      inTransaction = true;
      try {
        await grant();
        await assert.rejects(check(), expected);
      } finally {
        inTransaction = false;
        await db.query('rollback');
        await h.asAdmin();
      }
    };
    const assertion = error => error instanceof assert.AssertionError;
    // Obca osoba dopisana do firmy: kontrola „nie widzi nic" musi to wykryć.
    await failsInside(
      () => db.query("insert into public.company_members(company_id,user_id,role) values($1,$2,'viewer')", [who.companyId, users.outsider]),
      () => assertSeesNothing('outsider', who), assertion);
    // Sama poluzowana polityka odczytu jeszcze niczego nie odsłania (druga, restrykcyjna, nadal chroni);
    // dopiero poluzowanie obu otwiera tabelę i kontrola to wykrywa.
    const loosen = () => db.query('alter policy screening_criterion_read on public.screening_criterion_results using (true)');
    await failsInside(async () => {
      await loosen();
      await db.query('alter policy erasure_read_guard on public.screening_criterion_results using (true)');
    }, () => assertSeesNothing('outsider', who), error => assertion(error) && /screening_criterion_results/.test(error.message));
    await h.asAdmin();
    await db.query('begin');
    await loosen();
    await as('outsider');
    assert.equal((await db.query('select count(*)::int n from public.screening_criterion_results where company_id=$1', [who.companyId])).rows[0].n, 0);
    await db.query('rollback');
    // „Tylko odczyt" dostaje prawo zapisu: kontrola odmowy musi się wywalić (w bazie i w akcji).
    const promote = () => db.query("update public.company_members set role='recruiter' where company_id=$1 and user_id=$2", [who.companyId, users.viewer]);
    const doc = await document(who);
    await failsInside(promote, async () => {
      await as('viewer');
      await dbRefused(() => db.query('update public.candidate_documents set redacted_text=$2 where id=$1', [doc.id, 'x']));
    }, assertion);
    await failsInside(promote, async () => {
      await as('viewer');
      await appRefused(() => cv().editCv(who.companyId, who.candidate.id, doc.id, doc.version, {}, form({ redacted_text: 'x' })));
    }, assertion);
    // Po wycofaniu wszystko znów jest szczelne.
    await assertSeesNothing('outsider', who);
    await refusedForNonWriters('popraw anonimizacje', {
      sql: () => db.query('update public.candidate_documents set redacted_text=$2 where id=$1', [doc.id, 'x']),
    }, ['viewer']);
    assert.equal((await document(who)).redacted_text, doc.redacted_text);
  });
});
