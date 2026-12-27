// SC-021a (R9, issue #81): koszty AI dwóch fikcyjnych firm od początku do końca, bez klucza AI.
// Pełny łańcuch migracji na zwykłym PostgreSQL + prawdziwy kod aplikacji: worker screeningu,
// generowanie zadań, gateway, rejestr kosztów i budżety. Atrapą jest tylko dostawca (fetch): bez sieci.
// Pojedyncze reguły mają własne testy (ai-ledger-database, ai-budget-database, screening-gateway);
// ten plik sprawdza, że działają razem.
//
// „Rachunek" poniżej to NIE jest rachunek prawdziwego dostawcy. Liczy go sam test z tokenów, które
// oddała atrapa, i z cennika wpisanego w teście (stawki testowe), bez wołania sprawdzanego kodu.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { activeBoot, users } from './helpers/competency-active-fixture.mjs';
import { runScreeningAttempt } from '../lib/screening-worker.ts';
import { buildScreeningOpenAiRequest, sanitizeScreeningError, screeningEvidenceAiContract } from '../lib/screening-ai.ts';
import { createScreeningGatewayCall, screeningClaimAuthorizes } from '../lib/screening-gateway.ts';
import { screeningClaimRpcName } from '../lib/screening-claim-route.ts';
import { createExerciseBudgetClient, createExerciseLedgerWriter } from '../lib/ai-ledger-writer.ts';
import { withExerciseBudget } from '../lib/exercise-ai-budget.ts';
import { generateExerciseDraft } from '../lib/exercise-ai-generation.ts';
import { requestExerciseDraftViaGateway } from '../lib/exercise-ai-provider.ts';
import { createAiGateway } from '../lib/ai-gateway/gateway.ts';
import { createLedgerHook } from '../lib/ai-gateway/ledger.ts';
import { createBudgetGuard } from '../lib/ai-gateway/budget.ts';
import { createOpenAiAdapter } from '../lib/ai-gateway/openai.ts';
import { createAnthropicAdapter } from '../lib/ai-gateway/anthropic.ts';
import { gatewayRequestFromResponsesBody } from '../lib/ai-gateway/responses-bridge.ts';
import { validatePolicy } from '../lib/ai-gateway/policy.ts';
import { defaultAiPolicy } from '../lib/ai-gateway/default-policy.ts';

const MODEL = 'gpt-5.4-mini-2026-03-17';
const ALT_MODEL = 'gpt-synthetic-alt-2026-12-01';
const REASON = 'Fikcyjny budżet testowy';
const denied = error => error.code === '42501';

// Cennik testu: mikro-USD za 1 000 000 tokenów. Wpisany ręcznie, nie czytany z bazy.
const PRICE_LIST = {
  [MODEL]: { input: 1_000_000n, cached: 500_000n, output: 2_000_000n },
  [ALT_MODEL]: { input: 2_500_000n, cached: 250_000n, output: 10_000_000n },
};
/** Koszt jednego wywołania × 1 000 000 (dokładnie, bez zaokrągleń). */
const exactCost = ({ model, input, cached, output }) => {
  const p = PRICE_LIST[model];
  return BigInt(input - cached) * p.input + BigInt(cached) * p.cached + BigInt(output) * p.output;
};
const roundedUp = scaled => Number((scaled + 999_999n) / 1_000_000n);
const invoiceOf = calls => calls.reduce((sum, call) => sum + exactCost(call), 0n);
function assertWithinFivePercent(ledgerMicros, invoiceScaled) {
  const ledger = BigInt(ledgerMicros) * 1_000_000n;
  const gap = ledger > invoiceScaled ? ledger - invoiceScaled : invoiceScaled - ledger;
  assert.ok(invoiceScaled > 0n, 'pusty rachunek niczego nie dowodzi');
  assert.ok(gap * 100n < invoiceScaled * 5n, `rejestr ${ledger} i rachunek ${invoiceScaled} różnią się o 5% lub więcej`);
}

/** Atrapa dostawcy jednej firmy: oddaje kolejne kroki scenariusza i sama prowadzi listę naliczonych wywołań. */
function syntheticProvider(apiKey) {
  const steps = [], requests = [], billed = [], unexpected = [];
  const answer = body => {
    const payload = JSON.parse(body.input[1].content);
    return payload.untrusted_position
      ? { title: 'Raport', instructions: 'Przygotuj krótki raport.', expectedOutput: 'Raport.', durationMinutes: 20,
        criteria: payload.untrusted_position.required_competencies.map(competency => ({ competency,
          below: 'Pomija dane.', meets: 'Podaje dane.', above: 'Podaje dane i ryzyka.' })) }
      : { criteria: payload.criteria.map(c => ({ criterion_id: c.id, verdict: 'supported', evidence_quotes: ['SQL expertise'],
        missing_info: '', suggested_question: '', explanation: 'Wskazane w CV.' })) };
  };
  const envelope = (body, status, usage) => ({ id: `resp_${randomUUID()}`, status,
    ...(status === 'incomplete' ? { incomplete_details: { reason: 'max_output_tokens' } } : {}),
    output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer(body)) }] }],
    usage: { input_tokens: usage[0], output_tokens: usage[2], input_tokens_details: { cached_tokens: usage[1] } } });
  const bill = (body, [input, cached, output]) => { billed.push({ model: body.model, input, cached, output }); };
  return {
    apiKey, steps, requests, billed, unexpected,
    fetch: async (url, init) => {
      const body = JSON.parse(init.body), step = steps.shift();
      requests.push({ url: String(url), model: body.model, authorization: init.headers.authorization });
      if (!step) { unexpected.push(body.model); return new Response('{}', { status: 400 }); }
      if (step.before) await step.before();
      if (step.http) return new Response('{}', { status: step.http });
      bill(body, step.usage);
      // Model policzył i naliczył, ale odpowiedź do nas nie dotarła.
      if (step.lost) throw new TypeError('fetch failed');
      return Response.json(envelope(body, step.status ?? 'completed', step.usage));
    },
  };
}

test('SC-021a: koszty AI dwóch fikcyjnych firm od początku do końca (dostawca syntetyczny)', async t => {
  const e = await activeBoot(t, { fullChain: true }), { db, h } = e;
  const pool = e.pool();
  const inTx = async (role, fn, userId = '') => {
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query(`set local role ${role}`);
      await client.query("select set_config('request.jwt.claim.sub',$1,true)", [userId]);
      const result = await fn(client);
      await client.query('commit');
      return result;
    } catch (error) { await client.query('rollback'); throw error; } finally { client.release(); }
  };
  const one = async (client, sql, args) => (await client.query(sql, args)).rows[0]?.r;

  // Dwie firmy, dwóch właścicieli, operator platformy. Każda firma ma własny (fikcyjny) klucz dostawcy.
  const operator = randomUUID();
  const newCompany = async (name, owner) => {
    const f = await e.seed({ owner });
    const provider = syntheticProvider(`synthetic-key-${name}`);
    return { name, f, owner, id: f.companyId, provider, payloads: [] };
  };
  const A = await newCompany('A', users.owner), B = await newCompany('B', users.otherOwner);
  await h.asAdmin();
  await db.query('insert into auth.users values($1)', [operator]);
  await db.query('insert into public.platform_operators(user_id) values($1)', [operator]);
  await db.query(`insert into ai_ledger.prices(provider,model,price_version,currency,input_per_mtok_micros,cached_input_per_mtok_micros,
    output_per_mtok_micros,placeholder,approved,valid_from) values('openai',$1,'placeholder-sc021a-alt','USD',2500000,250000,10000000,true,false,now()-interval '1 day')`, [ALT_MODEL]);
  const setBudget = (company, limit) => inTx('authenticated',
    c => c.query('select ai_ledger.operator_set_company_budget($1,$2,$3,$4)', [company.id, limit, 'USD', REASON]), operator);
  const status = company => inTx('authenticated', c => one(c, 'select ai_ledger.company_budget_status($1) r', [company.id]), company.owner);

  // Zapis rejestru i rezerwacja budżetu: te same wywołania bazy co w workerze Edge, każde w osobnej transakcji.
  const screeningWriter = company => async payload => {
    await inTx('screening_worker', c => c.query('select public.record_screening_ai_attempt($1::jsonb)', [JSON.stringify(payload)]));
    company.payloads.push(payload);
  };
  const reserveScreening = op => inTx('screening_worker', c => one(c, 'select public.reserve_screening_ai_budget($1) r', [op]));
  const store = {
    claim: attemptId => inTx('screening_worker', async c => {
      const version = await one(c, 'select public.screening_attempt_result_schema_version($1) r', [attemptId]);
      const [claim] = (await c.query(`select * from public.${screeningClaimRpcName(Number(version))}($1)`, [attemptId])).rows;
      return claim ? { ...claim, company_id: await one(c, 'select public.screening_attempt_tenant($1) r', [attemptId]) } : null;
    }),
    complete: i => inTx('screening_worker', c => one(c, 'select public.complete_screening_evidence($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,null,null) r',
      [i.attemptId, i.leaseToken, i.inputFingerprint, i.analysisContractHash, JSON.stringify(i.findings), i.providerRequestId,
        i.providerResponseId, i.inputTokens, i.outputTokens, i.cachedInputTokens])),
    fail: i => inTx('screening_worker', c => one(c, 'select public.fail_screening_attempt($1,$2,$3,$4,$5,$6,null,null,null,null,null,null) r',
      [i.attemptId, i.leaseToken, i.inputFingerprint, i.analysisContractHash, i.errorCode, i.errorMessage])),
  };
  /** Nowy kandydat i zlecona analiza CV (kontrakt, którego używa aplikacja). */
  const newScreening = async company => {
    const candidate = await h.candidate(company.f), k = screeningEvidenceAiContract;
    await h.asAdmin();
    const fingerprint = await one(db, "select private.screening_material($1,false)->>'input_fingerprint' r", [candidate.application.id]);
    await h.asUser(company.owner);
    const [started] = (await db.query('select * from public.start_screening_analysis($1,$2,$3,$4,$5,$6,$7,$8,$9)', [candidate.application.id,
      fingerprint, k.payload_schema_version, k.result_schema_version, k.prompt_version, k.provider, k.model, k.model_revision, randomUUID()])).rows;
    return { op: started.attempt_id, candidateRef: candidate.application.id };
  };
  const runWorker = (company, op, policy = defaultAiPolicy) => runScreeningAttempt(op, {
    enabled: true, store, sleep: async () => {}, log: () => {},
    callOpenAi: createScreeningGatewayCall({ apiKey: company.provider.apiKey, fetchImpl: company.provider.fetch, policy, log: () => {},
      recordAttempt: screeningWriter(company), reserveBudget: reserveScreening }),
  });
  const screening = async (company, steps, policy) => {
    company.provider.steps.push(...steps);
    const job = await newScreening(company);
    return { ...job, result: await runWorker(company, job.op, policy) };
  };
  /** Propozycja zadania: kolejność jak w akcji serwera (budżet → miejsce → dostawca → zapis → zwolnienie). */
  const connect = () => pool.connect();
  const exercise = async (company, steps, policy) => {
    company.provider.steps.push(...steps);
    const { f } = company, key = randomUUID();
    await h.asAdmin();
    const [profile] = (await db.query('select industry, description, work_environment, company_values, size_band, updated_at::text from public.company_profiles where company_id=$1', [company.id])).rows;
    const budget = createExerciseBudgetClient(connect, company.id, f.recruitment.id);
    const write = createExerciseLedgerWriter(connect, company.id, f.recruitment.id);
    const result = await withExerciseBudget(budget, key, () => generateExerciseDraft({ position: f.position, company: profile ?? null }, f.position, {
      reserve: fp => inTx('authenticated', c => one(c, 'select public.reserve_exercise_ai_generation($1,$2,$3,$4,$5,$6) r',
        [company.id, f.recruitment.id, key, f.position.updated_at, profile?.updated_at ?? null, fp]), company.owner),
      finish: (fp, definition, provenance, error) => inTx('authenticated', c => one(c,
        'select public.finish_exercise_ai_generation($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7) r', [company.id, f.recruitment.id, key, fp,
          definition && JSON.stringify(definition), provenance && JSON.stringify(provenance), error]), company.owner),
      provide: payload => requestExerciseDraftViaGateway(payload, company.provider.apiKey, { companyId: company.id, operationId: key,
        recruitmentId: f.recruitment.id, mayGenerate: true, reserveBudget: budget.reserve,
        recordAttempt: async p => { await write(p); company.payloads.push(p); } }, { fetcher: company.provider.fetch, policy, log: () => {} }),
    }));
    return { op: key, candidateRef: null, result };
  };

  const ROW = `operation_id, company_id, process_id, candidate_ref, task, provider, model, model_key, policy_version, outcome, billing, status,
    input_tokens, cached_input_tokens, output_tokens, cost_micros, currency, price_placeholder`;
  const ledger = async (where = 'true', args = [], client = db) => {
    if (client === db) await h.asAdmin();
    return (await client.query(`select id, attempt_id, ${ROW} from ai_ledger.attempts where ${where} order by id`, args)).rows
      .map(r => ({ ...r, cost_micros: r.cost_micros === null ? null : Number(r.cost_micros) }));
  };
  const total = rows => rows.reduce((sum, r) => sum + (r.cost_micros ?? 0), 0);
  const companyRows = company => ledger('company_id=$1', [company.id]);
  const credits = async company => { await h.asAdmin(); return one(db, 'select available r from private.sc19_balances where company_id=$1', [company.id]); };
  const events = async company => { await h.asAdmin(); return (await db.query('select kind from ai_ledger.budget_events where company_id=$1 order by id', [company.id])).rows.map(r => r.kind); };
  /** Wiersze operacji: właściwa firma, rekrutacja, kandydat i dokładnie takie próby, tokeny i koszt. */
  const assertJob = async (company, job, task, attempts, model = MODEL) => {
    const rows = await ledger('operation_id=$1', [job.op]);
    assert.deepEqual(rows.map(r => [r.outcome, r.billing, r.status, r.input_tokens, r.cached_input_tokens, r.output_tokens, r.cost_micros]),
      attempts.map(([outcome, billing, state, usage]) => [outcome, billing, state, ...(usage ?? [null, null, null]),
        usage ? roundedUp(exactCost({ model, input: usage[0], cached: usage[1], output: usage[2] })) : state === 'released' ? 0 : null]));
    for (const r of rows) {
      assert.deepEqual([r.company_id, r.process_id, r.candidate_ref, r.task, r.provider, r.model],
        [company.id, company.f.recruitment.id, job.candidateRef, task, 'openai', model]);
    }
    assert.equal(new Set(rows.map(r => r.attempt_id)).size, attempts.length, 'każda fizyczna próba ma własny identyfikator');
    return rows;
  };

  await setBudget(A, 800_000);
  // Najgorszy szacunek jednej analizy to 384 000: przy limicie 470 000 już pierwsza analiza B daje ostrzeżenie.
  await setBudget(B, 470_000);

  await t.test('koszt każdego zlecenia, razem z ponowieniami, trafia do właściwej firmy', async () => {
    const a1 = await screening(A, [{ http: 500 }, { http: 429 }, { usage: [40_000, 10_000, 2_000] }]);
    assert.equal(a1.result.status, 'completed');
    await assertJob(A, a1, 'cv_screening', [['server_error', 'maybe_billed', 'unknown'], ['rate_limit', 'not_billed', 'released'],
      ['completed', 'billed', 'settled', [40_000, 10_000, 2_000]]]);
    // Zlecenie nieudane, ale naliczone przez dostawcę (ucięta odpowiedź): koszt zostaje, firma odzyskuje analizę z pakietu.
    const before = await credits(A);
    const a2 = await screening(A, [{ status: 'incomplete', usage: [110_000, 0, 4_000] }]);
    assert.deepEqual([a2.result.status, a2.result.code], ['failed', 'openai_invalid_output']);
    await assertJob(A, a2, 'cv_screening', [['incomplete', 'billed', 'settled', [110_000, 0, 4_000]]]);
    assert.equal(await credits(A), before);
    const a3 = await exercise(A, [{ usage: [20_001, 5, 1_777] }]);
    assert.ok(a3.result.exerciseId, JSON.stringify(a3.result));
    await assertJob(A, a3, 'exercise_generation', [['completed', 'billed', 'settled', [20_001, 5, 1_777]]]);

    const b1 = await screening(B, [{ http: 503 }, { usage: [33_333, 1_111, 777] }]);
    assert.equal(b1.result.status, 'completed');
    await assertJob(B, b1, 'cv_screening', [['server_error', 'maybe_billed', 'unknown'], ['completed', 'billed', 'settled', [33_333, 1_111, 777]]]);
    assert.deepEqual(await events(B), ['warning_80']);
    await setBudget(B, 5_000_000);
    const b2 = await exercise(B, [{ usage: [9_999, 0, 901] }]);
    assert.ok(b2.result.exerciseId, JSON.stringify(b2.result));
    await assertJob(B, b2, 'exercise_generation', [['completed', 'billed', 'settled', [9_999, 0, 901]]]);
    assert.deepEqual(await events(A), [], 'ostrzeżenie firmy B nie dotyczy firmy A');
  });

  await t.test('firma A: ostrzeżenie przy 80%, blokada przy 100%, trwające zlecenie dobiega końca', async () => {
    assert.equal((await status(A)).state, 'ok');
    // Zlecenie A w toku: dostawca dostał żądanie i jeszcze nie odpowiedział.
    let arrived, release;
    const inFlight = new Promise(resolve => { arrived = resolve; }), gate = new Promise(resolve => { release = resolve; });
    const running = await newScreening(A);
    A.provider.steps.push({ before: () => { arrived(); return gate; }, http: 503 }, { usage: [51_000, 2_000, 1_500] });
    const runningResult = runWorker(A, running.op);
    try {
      await Promise.race([inFlight, runningResult.then(r => assert.fail(`zlecenie skończyło się przed dostawcą: ${JSON.stringify(r)}`))]);
      const warned = await status(A);
      assert.equal(warned.state, 'warning');
      assert.ok(warned.committed_micros * 100 >= warned.limit_micros * 80 && warned.committed_micros < warned.limit_micros);
      assert.deepEqual(await events(A), ['warning_80']);

      // Nowe zlecenia odrzucone przed dostawcą: czytelny komunikat, analiza z pakietu wraca, zero wierszy kosztu.
      const calls = A.provider.requests.length, before = await credits(A);
      const refused = await screening(A, []);
      assert.deepEqual([refused.result.status, refused.result.code], ['failed', 'ai_budget_exceeded']);
      assert.equal(A.provider.requests.length, calls);
      await h.asAdmin();
      const message = await one(db, `select v.failure_message r from public.screening_analysis_versions v
        join public.screening_analysis_attempts t on t.analysis_id=v.id where t.id=$1`, [refused.op]);
      assert.equal(message, sanitizeScreeningError('ai_budget_exceeded'));
      assert.match(message, /^Miesięczny limit kosztów AI firmy został wyczerpany/);
      assert.equal(await credits(A), before);
      assert.deepEqual(await ledger('operation_id=$1', [refused.op]), []);
      assert.deepEqual(await events(A), ['warning_80', 'blocked_100']);
      await setBudget(A, 300_000);
      assert.equal((await status(A)).state, 'exceeded');
      const draft = await exercise(A, []);
      assert.match(draft.result.error, /^Miesięczny limit kosztów AI Twojej firmy został wyczerpany/);
      assert.equal(A.provider.requests.length, calls);
    } finally { release(); }
    // Mimo przekroczonego limitu trwające zlecenie ponawia próbę i zapisuje wynik.
    assert.equal((await runningResult).status, 'completed');
    await assertJob(A, running, 'cv_screening', [['server_error', 'maybe_billed', 'unknown'], ['completed', 'billed', 'settled', [51_000, 2_000, 1_500]]]);
  });

  await t.test('blokada firmy A nie dotyka firmy B, a koszty A nie obciążają budżetu B', async () => {
    const bBefore = await status(B), callsA = A.provider.requests.length;
    const refused = await screening(A, []);
    assert.equal(refused.result.code, 'ai_budget_exceeded');
    const b3 = await screening(B, [{ usage: [12_345, 345, 678] }]);
    assert.equal(b3.result.status, 'completed');
    await assertJob(B, b3, 'cv_screening', [['completed', 'billed', 'settled', [12_345, 345, 678]]]);
    assert.equal(A.provider.requests.length, callsA);
    const bAfter = await status(B);
    assert.equal(bAfter.state, 'ok');
    assert.equal(bAfter.settled_micros - bBefore.settled_micros, roundedUp(exactCost({ model: MODEL, input: 12_345, cached: 345, output: 678 })));
    for (const company of [A, B]) assert.equal((await status(company)).settled_micros, total(await companyRows(company)));
    assert.deepEqual([await events(A), await events(B)], [['warning_80', 'blocked_100'], ['warning_80']]);
  });

  await t.test('wybór modelu: nowa wersja polityki zmienia model i zapis, powrót przywraca poprzedni, tylko aktywny dostawca', async () => {
    const raw = JSON.parse(JSON.stringify(defaultAiPolicy)), next = 'sc021a-test-v2';
    raw.version = next;
    raw.models['openai-alt'] = { provider: 'openai', model: ALT_MODEL, revision: null, quality: 'standard', costRank: 5, enabled: true };
    // Nieaktywny dostawca jest w tej polityce najtańszy, włączony i pierwszy na liście.
    raw.models['anthropic-standard'] = { ...raw.models['anthropic-standard'], costRank: 0, enabled: true };
    Object.assign(raw.routes.cv_screening, { strategy: 'cheapest', candidates: ['anthropic-standard', 'openai-alt', 'openai-screening'] });
    const newPolicy = validatePolicy(raw);
    // Gateway z tym samym rejestrem i budżetem co worker, ale z polityką podaną wprost.
    const viaPolicy = async (policy, usage) => {
      const job = await newScreening(B), claim = await store.claim(job.op);
      B.provider.steps.push({ usage });
      const gateway = createAiGateway({ policy, adapters: [createOpenAiAdapter({ apiKey: B.provider.apiKey, fetchImpl: B.provider.fetch })],
        authorize: async ctx => ctx.companyId === claim.company_id && screeningClaimAuthorizes(claim, ctx.operationId, Date.now()),
        onAttempt: createLedgerHook(screeningWriter(B)), beforeOperation: createBudgetGuard(reserveScreening) });
      const { request } = gatewayRequestFromResponsesBody(buildScreeningOpenAiRequest(claim));
      const result = await gateway.run({ companyId: claim.company_id, operationId: job.op, task: 'cv_screening' }, request);
      await store.fail({ attemptId: job.op, leaseToken: claim.lease_token, inputFingerprint: claim.input_fingerprint,
        analysisContractHash: claim.analysis_contract_hash, errorCode: 'worker_internal_error', errorMessage: 'Koniec próby testowej.' });
      return { ...job, result };
    };
    for (const [policy, model, key, usage] of [[defaultAiPolicy, MODEL, 'openai-screening', [7_001, 1, 333]],
      [newPolicy, ALT_MODEL, 'openai-alt', [7_001, 1, 333]], [defaultAiPolicy, MODEL, 'openai-screening', [7_001, 1, 333]]]) {
      const job = await viaPolicy(policy, usage);
      assert.deepEqual([job.result.model, job.result.modelKey, job.result.policyVersion], [model, key, policy.version]);
      assert.equal(B.provider.requests.at(-1).model, model, 'model w żądaniu do dostawcy');
      const [row] = await assertJob(B, job, 'cv_screening', [['completed', 'billed', 'settled', usage]], model);
      assert.deepEqual([row.model_key, row.policy_version], [key, policy.version]);
    }
    // Dzisiejsze moduły mają model w kontrakcie wyniku: sama zmiana polityki jest odrzucana przed dostawcą, bez kosztu.
    const calls = B.provider.requests.length;
    const pinned = JSON.parse(JSON.stringify(raw));
    for (const task of ['cv_screening', 'exercise_generation']) Object.assign(pinned.routes[task], { strategy: 'pinned', candidates: ['openai-alt'] });
    const cv = await screening(B, [], validatePolicy(pinned)), draft = await exercise(B, [], validatePolicy(pinned));
    assert.equal(cv.result.code, 'contract_mismatch');
    assert.ok(draft.result.error && !draft.result.exerciseId);
    assert.equal(B.provider.requests.length, calls);
    assert.deepEqual(await ledger('operation_id=any($1)', [[cv.op, draft.op]]), []);
    const back = await screening(B, [{ usage: [8_000, 0, 400] }], defaultAiPolicy);
    assert.equal(back.result.status, 'completed');
    await assertJob(B, back, 'cv_screening', [['completed', 'billed', 'settled', [8_000, 0, 400]]]);

    assert.throws(() => createAiGateway({ policy: newPolicy, authorize: async () => true, onAttempt: async () => {},
      adapters: [createAnthropicAdapter({ apiKey: 'synthetic', fetchImpl: async () => assert.fail('nieaktywny dostawca') })] }), error => error.code === 'provider_inactive');
    for (const company of [A, B]) {
      for (const r of company.provider.requests) {
        assert.equal(new URL(r.url).host, 'api.openai.com');
        assert.equal(r.authorization, `Bearer ${company.provider.apiKey}`);
      }
    }
    assert.deepEqual([...new Set((await ledger()).map(r => r.provider))], ['openai']);
  });

  await t.test('powtórzony zapis i powtórzone zlecenie niczego nie księgują drugi raz', async () => {
    const before = await ledger(), budgets = [await status(A), await status(B)].map(s => s.committed_micros);
    assert.equal(before.length, A.payloads.length + B.payloads.length, 'każda zgłoszona próba ma wiersz');
    for (const company of [A, B]) {
      const calls = company.provider.requests.length;
      assert.equal(calls, company.payloads.length, 'każde wywołanie dostawcy ma zapis');
      const rows = await companyRows(company), write = createExerciseLedgerWriter(connect, company.id, company.f.recruitment.id);
      for (const payload of [...company.payloads]) {
        if (payload.task === 'exercise_generation') await write(payload);
        else await inTx('screening_worker', c => c.query('select public.record_screening_ai_attempt($1::jsonb)', [JSON.stringify(payload)]));
      }
      const finished = rows.find(r => r.task === 'cv_screening');
      assert.equal((await runWorker(company, finished.operation_id)).status, 'duplicate');
      assert.equal(company.provider.requests.length, calls);
    }
    assert.deepEqual(await ledger(), before);
    assert.deepEqual([await status(A), await status(B)].map(s => s.committed_micros), budgets);
  });

  await t.test('koszt w rejestrze = niezależnie policzony rachunek syntetyczny (różnica < 5%)', async () => {
    for (const company of [A, B]) {
      const rows = await companyRows(company), invoice = invoiceOf(company.provider.billed);
      const priced = rows.filter(r => r.cost_micros > 0);
      assert.equal(priced.length, company.provider.billed.length);
      assert.ok(rows.every(r => r.cost_micros === null || r.cost_micros === 0 || (r.currency === 'USD' && r.price_placeholder === true)));
      assertWithinFivePercent(total(rows), invoice);
      // W rzeczywistości dużo ściślej: jedyną różnicą jest zaokrąglenie każdej próby w górę do 1 mikro-USD.
      const excess = BigInt(total(rows)) * 1_000_000n - invoice;
      assert.ok(excess >= 0n && excess < BigInt(priced.length) * 1_000_000n);
    }
    // Panel operatora (SC-021-D) pokazuje te same kwoty, rozdzielone na firmy.
    const panel = await inTx('authenticated', async c => (await c.query(`select company_id, cost_micros from public.sc021_operator_ai_costs(
      (now() at time zone 'Europe/Warsaw')::date, (now() at time zone 'Europe/Warsaw')::date, 'company')`)).rows, operator);
    assert.deepEqual(new Map(panel.map(r => [r.company_id, Number(r.cost_micros.USD.placeholder)])),
      new Map([[A.id, total(await companyRows(A))], [B.id, total(await companyRows(B))]]));

    // Dowód negatywny: to samo wywołanie zaksięgowane drugi raz pod innym identyfikatorem psuje zgodność.
    const client = await pool.connect();
    try {
      await client.query('begin');
      const largest = A.payloads.reduce((a, b) => ((b.input_tokens ?? 0) > (a.input_tokens ?? 0) ? b : a));
      await client.query('set local role screening_worker');
      await client.query('select public.record_screening_ai_attempt($1::jsonb)', [JSON.stringify({ ...largest, attempt_id: randomUUID() })]);
      await client.query('reset role');
      const doubled = total(await ledger('company_id=$1', [A.id], client));
      assert.throws(() => assertWithinFivePercent(doubled, invoiceOf(A.provider.billed)), /5% lub więcej/);
    } finally { await client.query('rollback'); client.release(); }
    assertWithinFivePercent(total(await companyRows(A)), invoiceOf(A.provider.billed));
  });

  /** Lista miejsc, w których członek jednej firmy widzi coś z drugiej. Wymaga otwartej transakcji. */
  const leaks = async (client, me, other) => {
    const found = [];
    await client.query('savepoint probe');
    await client.query('set local role authenticated');
    await client.query("select set_config('request.jwt.claim.sub',$1,true)", [me.owner]);
    for (const table of ['attempts', 'budget_events']) {
      const { mine, foreign } = (await client.query(`select count(*) filter (where company_id=$1)::int mine,
        count(*) filter (where company_id=$2)::int foreign from ai_ledger.${table}`, [me.id, other.id])).rows[0];
      assert.ok(mine > 0, `${table}: firma ${me.name} widzi własne wiersze`);
      if (foreign > 0) found.push(table);
    }
    assert.ok((await one(client, 'select ai_ledger.company_budget_status($1) r', [me.id])).limit_micros > 0);
    for (const [name, sql, args] of [
      ['budget_status', 'select ai_ledger.company_budget_status($1)', [other.id]],
      ['company_budgets', 'select count(*) from ai_ledger.company_budgets', []],
      ['budget_reservations', 'select count(*) from ai_ledger.budget_reservations', []],
      ['operator_ai_costs', "select count(*) from public.sc021_operator_ai_costs(current_date, current_date, 'company')", []],
    ]) {
      await client.query('savepoint denied');
      try { await client.query(sql, args); found.push(name); } catch (error) { assert.ok(denied(error), `${name}: ${error.message}`); }
      await client.query('rollback to savepoint denied');
    }
    await client.query('rollback to savepoint probe');
    return found;
  };

  await t.test('żadna firma nie czyta kosztów, budżetu ani zdarzeń drugiej, a kontrola naprawdę wykrywa wyciek', async () => {
    const client = await pool.connect();
    const bothWays = async () => [await leaks(client, A, B), await leaks(client, B, A)];
    try {
      await client.query('begin');
      assert.deepEqual(await bothWays(), [[], []]);
      await client.query('rollback');
      // Dowód negatywny: psujemy po jednym zabezpieczeniu naraz, zawsze w wycofanej transakcji.
      for (const [sql, expected] of [
        ['create policy sc021a_leak on ai_ledger.attempts for select to authenticated using (true)', ['attempts']],
        ['create policy sc021a_leak on ai_ledger.budget_events for select to authenticated using (true)', ['budget_events']],
        [`create or replace function private.has_company_access(target_company uuid, write_access boolean default false)
          returns boolean language sql stable security definer set search_path = '' as 'select true'`, ['attempts', 'budget_events', 'budget_status']],
        ['grant select on ai_ledger.company_budgets, ai_ledger.budget_reservations to authenticated', ['company_budgets', 'budget_reservations']],
      ]) {
        await client.query('begin');
        await client.query(sql);
        assert.deepEqual(await bothWays(), [expected, expected], sql);
        await client.query('rollback');
      }
      await client.query('begin');
      assert.deepEqual(await bothWays(), [[], []], 'po wycofaniu znów bez wycieku');
    } finally { await client.query('rollback'); client.release(); }
    // Koszt firmy A nie da się też zapisać na firmę B.
    const forged = { ...A.payloads.find(p => p.task === 'cv_screening'), attempt_id: randomUUID(), company_id: B.id };
    await assert.rejects(inTx('screening_worker', c => c.query('select public.record_screening_ai_attempt($1::jsonb)', [JSON.stringify(forged)])), denied);
  });

  await t.test('zgubiona odpowiedź: rejestr pokazuje próbę bez kosztu, a budżet liczy ją z zapasem', async () => {
    // Znane ograniczenie: gdy dostawca naliczył, a odpowiedź nie dotarła, tokenów nie znamy.
    const lost = [90_000, 0, 3_000], ok = [10_000, 0, 500], before = await status(B);
    const job = await screening(B, [{ usage: lost, lost: true }, { usage: ok }]);
    assert.equal(job.result.status, 'completed');
    await assertJob(B, job, 'cv_screening', [['network_error', 'maybe_billed', 'unknown'], ['completed', 'billed', 'settled', ok]]);
    const recorded = BigInt(total(await companyRows(B))) * 1_000_000n, invoice = invoiceOf(B.provider.billed);
    assert.ok(recorded < invoice, 'rachunek dostawcy jest wyższy o zgubioną próbę');
    const after = await status(B);
    assert.equal(after.unknown_micros - before.unknown_micros, 128_000);
    assert.ok(BigInt(after.settled_micros + after.unknown_micros) * 1_000_000n >= invoice, 'budżet nie zaniża kosztu');
  });

  for (const company of [A, B]) assert.deepEqual([company.provider.steps, company.provider.unexpected], [[], []], 'scenariusz dostawcy zużyty co do kroku');
});
