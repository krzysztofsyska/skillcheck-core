// R1 SC-014a — one end-to-end database test of the competency test (WERYFIKACJA), BOTH modes:
//  - manual: AI task (synthetic provider stub) -> recruiter approves -> access only for the shortlisted
//    candidate -> candidate answers -> human assessment with a quote -> competency section of the
//    candidate report (the same loader the report page uses);
//  - automatic (auto_release): the task is released without a recruiter click -> the same path.
// Refusals: a candidate NOT on the shortlist gets nothing (rule R1, enforced in the database), a company
// without a WERYFIKACJA / ASSESSMENT CENTER package is refused. Negative proof: the "only the shortlist"
// check really fails when a stray access exists. Details (races, rollback, every code) stay in
// exercise-ai-auto-access-database, competency-package-gate-database and competency-active-*.
// Native disposable PostgreSQL, the whole migration chain, synthetic data only, no AI key, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { activeBoot, users, hash } from './helpers/competency-active-fixture.mjs';
import { loadCompetencyReportSection } from '../lib/candidate-report-competency.ts';

const code = (...codes) => error => codes.includes(error.code);
const packageRequired = error => error.code === 'PT402' && error.message === 'Competency test package required';
const answer = 'Plan wdrożenia obejmuje terminy i komunikację z zespołem.';
// Human assessment: criterion 0 rated with an exact quote from the answer, criterion 1 left without data.
const observations = [{ criterionIndex: 0, rating: 'meets', evidence: 'Plan wdrożenia' }, { criterionIndex: 1, rating: 'insufficient_data', evidence: '' }];

test('R1 SC-014a: competency test end to end in both modes, shortlist only, package required', async t => {
  const e = await activeBoot(t, { fullChain: true });
  const { db, h, call } = e;
  const scalar = async (sql, args = []) => { await h.asAdmin(); return (await db.query(sql, args)).rows[0].v; };
  const provenance = x => JSON.stringify({ provider: 'synthetic', model: 'fixture', prompt_version: 'v1', payload_schema_version: 1,
    result_schema_version: 1, input_fingerprint: 'a'.repeat(64), position_id: x.position.id, position_updated_at: x.position.updated_at });
  // The stub AI provider: records a proposal exactly as the generator would (no network, no key).
  const aiProposal = async (f, actor = f.owner) => {
    await h.asUser(actor);
    await db.query('select exercise_ai.record_proposal($1,$2,$3::jsonb,20)', [f.recruitment.id, f.definitionId, provenance(f)]);
  };
  const grantApplications = async f => {
    await h.asAdmin();
    return (await db.query('select application_id from private.competency_test_grants where recruitment_id=$1 order by application_id', [f.recruitment.id]))
      .rows.map(r => r.application_id);
  };
  // The check under test: the only applications with access are exactly the expected shortlisted ones.
  const assertOnlyShortlisted = async (f, expected, message) =>
    assert.deepEqual(await grantApplications(f), [...expected].sort(), message);
  // Minimal stand-in for the recruiter's RLS client, running the very same SQL functions and tables.
  const rlsClient = () => ({
    async rpc(name, args) {
      assert.match(name, /^[a-z_]+$/);
      try { return { data: (await db.query(`select public.${name}($1) as result`, [Object.values(args)[0]])).rows[0].result, error: null }; }
      catch (error) { return { data: null, error: { code: error.code } }; }
    },
    from(table) {
      assert.equal(table, 'exercise_definition_entries');
      const filters = new Map();
      const query = {
        select() { return query; },
        eq(column, value) { assert.match(column, /^[a-z_]+$/); filters.set(column, value); return query; },
        async maybeSingle() {
          const columns = [...filters.keys()];
          try {
            const rows = (await db.query(`select id,version,definition from public.exercise_definition_entries
              where ${columns.map((c, i) => `${c}=$${i + 1}`).join(' and ')}`, [...filters.values()])).rows;
            return { data: rows[0] ?? null, error: null };
          } catch (error) { return { data: null, error: { code: error.code } }; }
        },
      };
      return query;
    },
  });
  const report = async (f, userId, ownerId, canEdit = true) => {
    await h.asUser(userId);
    return loadCompetencyReportSection(rlsClient(), { companyId: f.companyId, recruitmentId: f.recruitment.id, applicationId: f.application.id },
      { userId, ownerId, canEdit }, true);
  };
  // Candidate side: the one-time link -> session -> start -> final answer.
  const candidateAnswers = async token => {
    const s = await e.exchange({ token });
    const a = await call('private.start_candidate_competency_test', [hash(s.session), randomUUID()]);
    assert.ok(a.attemptId);
    await call('private.submit_candidate_competency_test', [hash(s.session), JSON.stringify({ workSample: answer }), randomUUID()]);
    return a.attemptId;
  };
  // Recruiter side: human assessment with a quote, then the competency section of the candidate report.
  const assessAndReport = async (f, reviewer, attemptId) => {
    await h.asUser(reviewer);
    const access = (await call('public.list_competency_test_access', [f.application.id])).access;
    assert.deepEqual(access.map(x => [x.state, x.attemptId]), [['submitted', attemptId]]);
    assert.equal((await call('public.read_competency_test_response', [attemptId])).definitionId, f.definitionId);
    await call('public.save_competency_test_review', [attemptId, 0, JSON.stringify(observations)]);
    const section = await report(f, reviewer, f.owner);
    assert.equal(section.kind, 'list');
    assert.equal(section.tests.length, 1);
    const [test1] = section.tests;
    assert.equal(test1.attemptId, attemptId);
    assert.equal(test1.state, 'submitted');
    assert.equal(test1.review.totalCriteria, 2);
    assert.equal(test1.review.evidencedCriteria, 1);
    const [first, second] = test1.review.criteria;
    assert.deepEqual([first.competency, first.rating, first.evidence], ['Planowanie', 'meets', 'Plan wdrożenia']);
    assert.ok(answer.includes(first.evidence), 'the quote is taken from the candidate answer');
    assert.ok(first.rubric);
    assert.deepEqual([second.rating, second.evidence, second.rubric], ['insufficient_data', null, null], 'a gap stays explicit');
    assert.doesNotMatch(JSON.stringify(section), /"(score|rank|ranking|recommendation|hiringDecision|decision|total|average)"/i, 'no score, ranking or decision');
    return section;
  };

  // ---- Manual mode: company M with the WERYFIKACJA package ----
  const m = await e.seed({ owner: users.owner, package: 'WERYFIKACJA' });
  const mOff = await e.seed({ tenant: m, shortlist: false });
  await h.asAdmin();
  await db.query("insert into public.company_members(company_id,user_id,role) values($1,$2,'recruiter'),($1,$3,'viewer')", [m.companyId, users.recruiter, users.viewer]);
  let manualAttempt;

  await t.test('manual: the AI proposal waits; nobody gets access before the recruiter approves it', async () => {
    await aiProposal(m);
    await h.asAdmin();
    assert.deepEqual((await db.query('select approved_at is not null as approved, approval_mode from exercise_ai.proposals where definition_entry_id=$1', [m.definitionId])).rows,
      [{ approved: false, approval_mode: null }]);
    await h.asUser(users.recruiter);
    assert.deepEqual(await call('public.issue_exercise_ai_auto_access', [m.companyId, m.recruitment.id]),
      { autoRelease: false, issued: 0, access: [], total: 0, truncated: false });
    await assertOnlyShortlisted(m, [], 'nothing issued yet');
  });

  await t.test('manual: after approval only the shortlisted candidate gets access; the candidate off the shortlist gets nothing (R1)', async () => {
    await h.asUser(users.recruiter);
    await db.query('select exercise_ai.approve_proposal($1)', [m.definitionId]);
    // R1: a candidate who is not on the shortlist is refused, with the same error as any unavailable access.
    await assert.rejects(e.issue({ ...mOff, owner: users.recruiter }), code('42501', 'PT404', 'PT409', 'PT422'));
    await assertOnlyShortlisted(m, [], 'refused candidate left nothing behind');
    // A viewer cannot issue access either.
    await assert.rejects(e.issue({ ...m, owner: users.viewer }), code('42501', 'PT404'));
    const grant = await e.issue({ ...m, owner: users.recruiter });
    assert.match(grant.token, /^[0-9a-f]{64}$/);
    await assertOnlyShortlisted(m, [m.application.id]);
    m.grant = grant;
    // SC-015s: test wydany, kandydat go jeszcze nie zaczął — raport mówi to wprost, nie „nie ma testu".
    assert.deepEqual(await report(m, users.recruiter, m.owner), { kind: 'empty', message: 'Test kompetencji został wydany. Kandydat jeszcze go nie rozpoczął.' });
  });

  await t.test('manual: the shortlisted candidate answers; human assessment with a quote reaches the candidate report', async () => {
    manualAttempt = await candidateAnswers(m.grant.token);
    await assessAndReport(m, users.recruiter, manualAttempt);
  });

  await t.test('manual: the report is closed to a viewer, to another company, and the answer is unreadable to them', async () => {
    assert.equal((await report(m, users.viewer, m.owner, false)).kind, 'no_access');
    await h.asUser(users.otherOwner);
    await assert.rejects(call('public.read_competency_test_response', [manualAttempt]), code('42501', 'PT404'));
    const foreign = await report(m, users.otherOwner, users.otherOwner);
    assert.notEqual(foreign.kind, 'list', 'another company never gets the competency section');
    assert.doesNotMatch(JSON.stringify(foreign), /Plan wdrożenia/);
  });

  // ---- Automatic mode: company A with the WERYFIKACJA package, release without a recruiter click ----
  const a = await e.seed({ owner: users.otherOwner, package: 'WERYFIKACJA' });
  const aOff = await e.seed({ tenant: a, shortlist: false });
  let autoAttempt;

  await t.test('automatic: the AI task is released without approval and access goes only to the shortlist', async () => {
    await h.asUser(a.owner);
    assert.equal(await call('public.set_exercise_ai_auto_release', [a.companyId, a.recruitment.id, true]), true);
    await aiProposal(a);
    await h.asAdmin();
    const proposal = (await db.query('select approved_by, approved_at is not null as approved, approval_mode from exercise_ai.proposals where definition_entry_id=$1', [a.definitionId])).rows[0];
    assert.deepEqual([proposal.approved, proposal.approval_mode], [true, 'auto'], 'released with no recruiter action');
    await h.asUser(a.owner);
    const issued = await call('public.issue_exercise_ai_auto_access', [a.companyId, a.recruitment.id]);
    assert.equal(issued.autoRelease, true);
    assert.equal(issued.issued, 1);
    assert.deepEqual(issued.access.map(x => x.applicationId), [a.application.id]);
    assert.equal(JSON.stringify(issued).includes('token'), false, 'the link secret is not returned by the automatic release');
    await assertOnlyShortlisted(a, [a.application.id], 'R1: no access for the candidate off the shortlist');
    assert.equal(await scalar('select count(*)::int v from private.competency_test_grants where application_id=$1', [aOff.application.id]), 0);
    // The recruiter hands over the link through the existing rotation (the same one the manual mode uses).
    await h.asUser(a.owner);
    a.link = await call('public.rotate_competency_test_grant', [issued.access[0].grantId, issued.access[0].revision, randomUUID()]);
    assert.match(a.link.token, /^[0-9a-f]{64}$/);
  });

  await t.test('automatic: the shortlisted candidate answers; the same assessment and report path works', async () => {
    autoAttempt = await candidateAnswers(a.link.token);
    assert.notEqual(autoAttempt, manualAttempt);
    const section = await assessAndReport(a, a.owner, autoAttempt);
    assert.equal(section.tests[0].review.reviewer, 'Ty (właściciel konta firmy)');
  });

  await t.test('automatic: a candidate added to the shortlist later is covered once; one removed gets no new access', async () => {
    await h.asUser(a.owner);
    await h.completedApplication(aOff, ['meets', 'meets', 'meets', 'meets', 'meets']);
    const entry = await h.add(aOff);
    await h.asUser(a.owner);
    assert.equal((await call('public.issue_exercise_ai_auto_access', [a.companyId, a.recruitment.id])).issued, 1);
    await assertOnlyShortlisted(a, [a.application.id, aOff.application.id]);
    await h.asUser(a.owner);
    await h.remove(entry);
    assert.equal((await call('public.issue_exercise_ai_auto_access', [a.companyId, a.recruitment.id])).issued, 0);
  });

  // ---- No package: nothing is issued in either mode ----
  const free = await e.seed({ owner: users.viewer, package: null });
  await t.test('no WERYFIKACJA / ASSESSMENT CENTER package: manual and automatic issuance refused, nothing written', async () => {
    await assert.rejects(e.issue(free), packageRequired);
    await h.asUser(free.owner);
    assert.equal(await call('public.set_exercise_ai_auto_release', [free.companyId, free.recruitment.id, true]), true);
    await aiProposal(free);
    await h.asUser(free.owner);
    await assert.rejects(call('public.issue_exercise_ai_auto_access', [free.companyId, free.recruitment.id]), packageRequired);
    await assertOnlyShortlisted(free, []);
    assert.equal(await scalar('select count(*)::int v from public.competency_test_attempts where company_id=$1', [free.companyId]), 0);
  });

  // ---- Negative proof: the shortlist check would notice a leak ----
  await t.test('negative proof: a stray access outside the shortlist makes the check fail, and the database still refuses to use it', async () => {
    await assertOnlyShortlisted(m, [m.application.id]); // green before the stray access
    await h.asAdmin();
    await db.query('begin'); // the stray access is rolled back at the end: access history is immutable
    // The insert trigger wants an actor (as a stray write by a privileged job would carry one).
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [users.recruiter]);
    const stray = (await db.query(`insert into private.competency_test_grants(company_id,candidate_id,recruitment_id,application_id,definition_entry_id,
      token_digest,start_by_at,created_by,issuance_request_key,event_request_key)
      values($1,$2,$3,$4,$5,$6,now()+interval '1 hour',$7,$8,$9) returning id`,
    [mOff.companyId, mOff.application.candidate_id, mOff.recruitment.id, mOff.application.id, m.definitionId,
      createHash('sha256').update(randomBytes(32)).digest(), users.recruiter, randomUUID(), randomUUID()])).rows[0].id;
    await assert.rejects(assertOnlyShortlisted(m, [m.application.id]), assert.AssertionError, 'the check detects the leak');
    // Defence in depth (R1 at every use): the link of a candidate off the shortlist cannot be handed over.
    await h.asUser(users.recruiter);
    await assert.rejects(call('public.rotate_competency_test_grant', [stray, 1, randomUUID()]), code('PT404'));
    await db.query('rollback');
    await h.asAdmin();
    await assertOnlyShortlisted(m, [m.application.id], 'green again once the stray access is rolled back');
  });
});
