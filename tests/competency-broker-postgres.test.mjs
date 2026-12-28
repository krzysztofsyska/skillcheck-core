import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {hash} from './helpers/competency-attempt-fixture.mjs';
import {lifecycleRules} from './helpers/erasure-lifecycle-fixture.mjs';
import {startCompetencyHttps,httpSession,findCookie,createSharedLimiter} from './helpers/competency-broker-harness.mjs';

const requestKey=()=>randomUUID();
const body=(operation,fields={})=>JSON.stringify({operation,...fields});
const denied=r=>[400,403,404,409,413,415,422,429,503].includes(r.status);
function security(r){
 assert.match(r.headers['cache-control'],/no-store/);
 assert.equal(r.headers['referrer-policy'],'no-referrer');
 assert.equal(r.headers['access-control-allow-origin'],undefined);
 assert.doesNotMatch(r.raw,/criteria|company_id|candidate_id|submission_digest|token_digest/);
}
test('B3 real HTTPS -> restricted PostgreSQL16: committed exchange/start/180min/draft/submit/receipt',async t=>{
 const e=await startCompetencyHttps(t);
 const f=await e.seed({duration:180}),g=await e.issue(f);
 const s=await httpSession(e,g);
 const cookies=e.pool.totalCount;
 assert.ok(cookies<=4);
 const inspect=await e.request('inspect',{csrf:s.csrf,cookie:s.cookie});
 assert.equal(inspect.status,200);security(inspect);
 assert.deepEqual(Object.keys(inspect.data).sort(),['durationMinutes','label','revisionId','state','version']);
 assert.equal(inspect.data.state,'not_started');assert.equal(inspect.data.durationMinutes,180);assert.doesNotMatch(inspect.raw,/Poufny tytuł/);
 const started=await e.request('start',{csrf:s.csrf,cookie:s.cookie,body:body('start',{requestKey:requestKey()})});
 assert.equal(started.status,200,started.raw);security(started);
 assert.equal(started.data.state,'in_progress');assert.equal(started.data.test.title,'Poufny tytuł zadania');
 const deadline=Date.parse(started.data.deadlineAt),start=Date.parse(started.data.startedAt);
 assert.equal(Math.round((deadline-start)/60000),180);
 assert.equal(JSON.stringify(started.data).includes('"criteria"'),false);
 const recovered=await e.request('inspect',{csrf:s.csrf,cookie:s.cookie});assert.equal(recovered.status,200);
 assert.equal(recovered.data.deadlineAt,started.data.deadlineAt);
 const saveKey=requestKey();
 const saved=await e.request('save',{csrf:s.csrf,cookie:s.cookie,body:body('save',{draft:'Fikcyjny plan',expectedVersion:0,requestKey:saveKey})});
 assert.equal(saved.status,200);assert.equal(saved.data.version,1);
 const retry=await e.request('save',{csrf:s.csrf,cookie:s.cookie,body:body('save',{draft:'Fikcyjny plan',expectedVersion:0,requestKey:saveKey})});
 assert.equal(retry.status,200);assert.equal(retry.data.version,1);
 const conflict=await e.request('save',{csrf:s.csrf,cookie:s.cookie,body:body('save',{draft:'Konflikt',expectedVersion:0,requestKey:requestKey()})});
 assert.equal(conflict.status,409);
 const resumed=await e.request('inspect',{csrf:s.csrf,cookie:s.cookie});
 assert.deepEqual(resumed.data.draft,{text:'Fikcyjny plan',version:1});
 const invalid=await e.request('submit',{csrf:s.csrf,cookie:s.cookie,body:body('submit',{answer:{workSample:'!!!'},requestKey:requestKey()})});
 assert.equal(invalid.status,422);security(invalid);
 const persisted=await e.request('inspect',{csrf:s.csrf,cookie:s.cookie});
 assert.equal(persisted.data.draft.text,'Fikcyjny plan','invalid submit never erases draft');
 const answer={workSample:' Plan bezpiecznego wdrożenia z komunikacją. '};
 const receipt=await e.request('submit',{csrf:s.csrf,cookie:s.cookie,body:body('submit',{answer,requestKey:requestKey()})});
 assert.equal(receipt.status,200);security(receipt);
 assert.deepEqual(Object.keys(receipt.data).sort(),['attemptId','state']);
 const replay=await e.request('submit',{csrf:s.csrf,cookie:s.cookie,body:body('submit',{answer:{workSample:'Plan bezpiecznego wdrożenia z komunikacją.'},requestKey:requestKey()})});
 assert.equal(replay.status,200);assert.deepEqual(replay.data,receipt.data);
 const status=await e.request('status',{csrf:s.csrf,cookie:s.cookie});
 assert.equal(status.status,200);assert.deepEqual(status.data,receipt.data);
 const after=await e.request('save',{csrf:s.csrf,cookie:s.cookie,body:body('save',{draft:'Inny tekst',expectedVersion:1,requestKey:requestKey()})});
 assert.equal(after.status,409);
 await e.h.asAdmin();
 const draft=(await e.db.query('select count(*)::int n from private.competency_test_drafts where attempt_id=$1',[receipt.data.attemptId])).rows[0].n;
 assert.equal(draft,0);
});
test('B3 real HTTPS: only one exchange, lost response demands issuer rotation, no reused grant secret',async t=>{
 const e=await startCompetencyHttps(t);
 const f=await e.seed(),g=await e.issue(f),s=await httpSession(e,g);
 assert.equal((await e.request('bootstrap',{cookie:s.cookie,headers:{'x-sc014-intent':'bootstrap'}})).status,200);
 const pre=await e.request('bootstrap',{headers:{'x-sc014-intent':'bootstrap'}});
 assert.equal(pre.status,200);
 const init=findCookie(pre,'__Secure-sc014_b3_preflight');
 const again=await e.request('exchange',{cookie:init,csrf:pre.data.csrf,body:body('exchange',{token:g.token})});
 assert.ok(denied(again),'committed grant session cannot be replayed');
 assert.equal(again.headers['set-cookie'],undefined);
 await e.h.asUser(f.owner);
 await e.call('public.revoke_competency_test_grant',[g.grantId,requestKey()]);
 const revoked=await e.request('inspect',{csrf:s.csrf,cookie:s.cookie});
 assert.equal(revoked.status,404);
 assert.equal((await e.request('status',{csrf:s.csrf,cookie:s.cookie})).status,404);
});
test('B3 real PostgreSQL two tenants, revocation and one-session isolation',async t=>{
 const e=await startCompetencyHttps(t);
 const fA=await e.seed(),gA=await e.issue(fA);
 const fB=await e.seed(),gB=await e.issue(fB);
 const sA=await httpSession(e,gA);
 const sB=await httpSession(e,gB);
 const ownA=await e.request('inspect',{csrf:sA.csrf,cookie:sA.cookie});
 const ownB=await e.request('inspect',{csrf:sB.csrf,cookie:sB.cookie});
 assert.equal(ownA.status,200);assert.equal(ownB.status,200);
 assert.equal(ownA.data.revisionId,fA.definitionId);
 assert.equal(ownB.data.revisionId,fB.definitionId);
 assert.notEqual(ownA.data.revisionId,ownB.data.revisionId);
 const wrongCsrf=await e.request('start',{csrf:sA.csrf,cookie:sB.cookie,body:body('start',{requestKey:requestKey()})});
 assert.equal(wrongCsrf.status,403);
 const noSession=await e.request('inspect',{csrf:sA.csrf});assert.equal(noSession.status,403);
 await e.h.asUser(fA.owner);
 await e.call('public.revoke_competency_test_grant',[gA.grantId,requestKey()]);
 assert.equal((await e.request('inspect',{csrf:sA.csrf,cookie:sA.cookie})).status,404);
 assert.equal((await e.request('inspect',{csrf:sB.csrf,cookie:sB.cookie})).status,200);
});
test('B3 origin, CORS, no trust in caller proxy headers, HTTP errors never leak SQL',async t=>{
 const e=await startCompetencyHttps(t);
 const f=await e.seed(),g=await e.issue(f);
 const pre=await e.request('bootstrap',{headers:{'x-sc014-intent':'bootstrap'}});
 assert.equal(pre.status,200);
 const init=findCookie(pre,'__Secure-sc014_b3_preflight');
 for(const headers of [
  {origin:'https://evil.test'},
  {'sec-fetch-site':'cross-site'},
  {'content-encoding':'gzip'},
  {'content-type':'text/plain'},
  {'x-oversized':'x'.repeat(8200)}
 ]){
  const refused=await e.request('exchange',{csrf:pre.data.csrf,cookie:init,headers,body:body('exchange',{token:g.token})});
  assert.ok(denied(refused));security(refused);
 }
 const bad=await e.request('exchange',{csrf:pre.data.csrf,cookie:init,headers:{'x-forwarded-for':'192.168.0.1','x-real-ip':'198.51.100.2'},body:'{"operation":"exchange","token":"BAD"}'});
 assert.equal(bad.status,400);
 const {cookie,csrf}=await httpSession(e,g);
 assert.equal((await e.request('inspect',{cookie,csrf:'f'.repeat(64)})).status,403);
});

test('B3 real HTTPS concurrency: uncommitted autosave and revoke block submit/status across separate PG connections',async t=>{
 const e=await startCompetencyHttps(t);
 const f=await e.seed(),g=await e.issue(f),s=await httpSession(e,g);
 const start=await e.request('start',{cookie:s.cookie,csrf:s.csrf,body:body('start',{requestKey:requestKey()})});
 assert.equal(start.status,200);
 const digest=hash(s.cookie.split('=')[1]);
 const gateway=await e.connect(null);await e.asGateway(gateway);
 await gateway.query('begin');
 const draft=await e.call('private.save_candidate_competency_test_draft',[digest,'Syntetyczna odpowiedź robocza',0,requestKey()],gateway);
 assert.equal(draft.version,1);
 const answer={workSample:'Syntetyczny plan wdrożenia i komunikacji.'};
 const attempt=await e.request('submit',{cookie:s.cookie,csrf:s.csrf,body:body('submit',{answer,requestKey:requestKey()})});
 assert.equal(attempt.status,409,'uncommitted autosave locks application until commit');
 await gateway.query('commit');
 const receipt=await e.request('submit',{cookie:s.cookie,csrf:s.csrf,body:body('submit',{answer,requestKey:requestKey()})});
 assert.equal(receipt.status,200);assert.equal(receipt.data.state,'submitted');
 const staff=await e.connect(f.owner);
 await e.actor(staff,f.owner);await staff.query('set role authenticated');
 await staff.query('begin');
 await e.call('public.revoke_competency_test_grant',[g.grantId,requestKey()],staff);
 const busy=await e.request('status',{cookie:s.cookie,csrf:s.csrf});
 assert.equal(busy.status,409,'uncommitted revoke blocks candidate status');
 await staff.query('commit');
 const revoked=await e.request('status',{cookie:s.cookie,csrf:s.csrf});
 assert.equal(revoked.status,404,'revocation instantly overrides live cookie');
});
test('B3 real HTTPS: freeze wins over live receipt; failure to freeze during gateway transaction is safe',async t=>{
 const e=await startCompetencyHttps(t);
 const f=await e.seed(),g=await e.issue(f),s=await httpSession(e,g);
 assert.equal((await e.request('start',{cookie:s.cookie,csrf:s.csrf,body:body('start',{requestKey:requestKey()})})).status,200);
 assert.equal((await e.request('submit',{cookie:s.cookie,csrf:s.csrf,body:body('submit',{answer:{workSample:'Plan fikcyjnej rekrutacji.'},requestKey:requestKey()})})).status,200);
 await e.h.asUser(f.owner);
 await e.x.policy(f,0,lifecycleRules);
 f.resolutionId=await e.x.resolve(f,[f.candidate.id]);
 const gateway=await e.connect(null);await e.asGateway(gateway);
 await gateway.query('begin');
 assert.equal((await e.call('private.status_candidate_competency_test',[hash(s.cookie.split('=')[1])],gateway)).state,'submitted');
 await assert.rejects(e.x.freeze(f),error=>error.code==='PT409');
 await gateway.query('commit');
 await e.x.freeze(f);
 const after=await e.request('status',{cookie:s.cookie,csrf:s.csrf});
 assert.ok([403,404,409].includes(after.status),'frozen erasure scope denies previously issued cookie');
 security(after);
});

test('B3 shared real Redis limiter: global and per-source budget across independent instances',async t=>{
 execFileSync('redis-cli',['-h','127.0.0.1','-p','6379','FLUSHDB'],{stdio:'ignore'});
 const suffix=randomUUID().replaceAll('-','');
 // To avoid Redis test overlap, EVAL keys are minute scoped, and the workflow
 // runs a single test worker; flush only this isolated Redis instance upfront.
 // First demonstrate two client objects share one Redis state under the same HMAC.
 const limiterA=createSharedLimiter({global:6,source:3});
 const limiterB=createSharedLimiter({global:6,source:3});
 const minute=Math.floor(Date.now()/60000);
 const source=()=>'e'.repeat(64),other=()=>'d'.repeat(64);
 const results=[
  await limiterA.consume(source,minute),
  await limiterB.consume(source,minute),
  await limiterA.consume(source,minute),
  await limiterB.consume(source,minute)
 ];
 assert.deepEqual(results,[true,true,true,false],suffix);
 const more=[await limiterB.consume(other,minute),await limiterA.consume(other,minute),await limiterB.consume(other,minute)];
 assert.deepEqual(more,[true,true,true]);
 assert.equal(await limiterA.consume(()=>'c'.repeat(64),minute),false,'global cap is shared');
});

test('SC-016s #338 L1: candidate A cannot read or write candidate B in the same company and recruitment (broker and DB path), with negative proof',async t=>{
 const e=await startCompetencyHttps(t);
 // One company, one recruitment, one test definition, two different candidates/applications.
 const fA=await e.seed();
 const fB={...await e.h.candidate(fA),definitionId:fA.definitionId,definition:fA.definition};
 assert.equal(fB.companyId,fA.companyId);assert.equal(fB.recruitment.id,fA.recruitment.id);
 assert.notEqual(fB.candidate.id,fA.candidate.id);assert.notEqual(fB.application.id,fA.application.id);
 const gA=await e.issue(fA),gB=await e.issue(fB);
 assert.notEqual(gA.grantId,gB.grantId);
 const sA=await httpSession(e,gA),sB=await httpSession(e,gB);
 assert.notEqual(sA.cookie,sB.cookie);
 const MARK_A='SC016S-SZKIC-KANDYDATA-A',MARK_B='SC016S-SZKIC-KANDYDATA-B',ANSWER_B='SC016S-ODPOWIEDZ-KANDYDATA-B';
 const as=(s,operation,fields)=>e.request(operation,{csrf:s.csrf,cookie:s.cookie,body:fields===undefined?undefined:body(operation,fields)});
 // Detector shared by every "no leak" assertion; the negative proof below shows it is not vacuous.
 const leaks=(r,marker)=>r.raw.includes(marker);
 for(const s of [sA,sB])assert.equal((await as(s,'start',{requestKey:requestKey()})).status,200);
 assert.equal((await as(sA,'save',{draft:MARK_A,expectedVersion:0,requestKey:requestKey()})).status,200);
 const savedB=await as(sB,'save',{draft:MARK_B,expectedVersion:0,requestKey:requestKey()});
 assert.equal(savedB.status,200);assert.equal(savedB.data.version,1);
 await e.h.asAdmin();
 const attempt=async f=>(await e.db.query('select id,state,work_sample from public.competency_test_attempts where application_id=$1',[f.application.id])).rows;
 const draftOf=async f=>(await e.db.query('select d.draft_text,d.version from private.competency_test_drafts d join public.competency_test_attempts a on a.id=d.attempt_id where a.application_id=$1',[f.application.id])).rows;
 const [attemptA]=await attempt(fA),[attemptB]=await attempt(fB);
 assert.ok(attemptA&&attemptB);assert.notEqual(attemptA.id,attemptB.id);
 const snapshotB=async()=>JSON.stringify({attempt:await attempt(fB),draft:await draftOf(fB)});
 const beforeB=await snapshotB();

 // READ through the broker: A's session returns only A's draft, never B's.
 const readA=await as(sA,'inspect');
 assert.equal(readA.status,200);assert.equal(readA.data.draft.text,MARK_A);
 assert.equal(leaks(readA,MARK_B),false,'A never reads B draft');
 assert.equal(leaks(await as(sA,'status'),MARK_B),false);
 // WRITE through the broker with A's own cookie/CSRF but pointing at B: the shape has no way to name another attempt.
 for(const extra of [{attemptId:attemptB.id},{applicationId:fB.application.id},{candidateId:fB.candidate.id},{grantId:gB.grantId}]){
  const forged=await as(sA,'save',{draft:'ZAPIS-A-DO-B',expectedVersion:1,requestKey:requestKey(),...extra});
  assert.ok(denied(forged),'save with a foreign id is refused: '+JSON.stringify(Object.keys(extra)));
  assert.equal(leaks(forged,MARK_B),false);
 }
 // Mixed credentials: A's cookie with B's CSRF and the reverse are refused and change nothing.
 for(const [cookie,csrf] of [[sA.cookie,sB.csrf],[sB.cookie,sA.csrf]]){
  const mixed=await e.request('save',{cookie,csrf,body:body('save',{draft:'ZAPIS-MIESZANY',expectedVersion:1,requestKey:requestKey()})});
  assert.equal(mixed.status,403);assert.equal(leaks(mixed,MARK_B),false);
 }
 // A forged/unknown session cookie reaches nobody's attempt.
 const unknown=await e.request('inspect',{csrf:sA.csrf,cookie:sA.cookie.split('=')[0]+'='+'0'.repeat(sA.cookie.split('=')[1].length)});
 assert.ok(denied(unknown));assert.equal(leaks(unknown,MARK_B),false);
 // A saves and submits legitimately; B's rows stay byte-for-byte identical.
 assert.equal((await as(sA,'save',{draft:MARK_A+'-2',expectedVersion:1,requestKey:requestKey()})).status,200);
 const receiptA=await as(sA,'submit',{answer:{workSample:'Plan kandydata A, fikcyjny.'},requestKey:requestKey()});
 assert.equal(receiptA.status,200);assert.equal(receiptA.data.attemptId,attemptA.id);
 await e.h.asAdmin();
 assert.equal(await snapshotB(),beforeB,'A actions did not touch B attempt or draft');
 assert.equal((await attempt(fB))[0].state,'in_progress');
 // B still sees exactly its own draft and its own attempt state.
 const readB=await as(sB,'inspect');
 assert.equal(readB.status,200);assert.deepEqual(readB.data.draft,{text:MARK_B,version:1});
 assert.equal(readB.data.state,'in_progress');assert.equal(leaks(readB,'Plan kandydata A'),false);assert.equal(leaks(readB,MARK_A),false);
 // Same from B's side: B submits, A's receipt and stored answer are unchanged.
 const afterA=JSON.stringify(await attempt(fA));
 const receiptB=await as(sB,'submit',{answer:{workSample:ANSWER_B},requestKey:requestKey()});
 assert.equal(receiptB.status,200);assert.equal(receiptB.data.attemptId,attemptB.id);assert.notEqual(receiptB.data.attemptId,receiptA.data.attemptId);
 await e.h.asAdmin();
 assert.equal(JSON.stringify(await attempt(fA)),afterA,'B actions did not touch A attempt');
 const statusA=await as(sA,'status');
 assert.deepEqual(statusA.data,receiptA.data);assert.equal(leaks(statusA,ANSWER_B),false);
 assert.equal(leaks(await as(sA,'inspect'),ANSWER_B),false);

 // DB path: the gateway functions resolve only the caller's session digest.
 const digestA=hash(sA.cookie.split('=')[1]),digestB=hash(sB.cookie.split('=')[1]);
 const gateway=await e.connect(null);await e.asGateway(gateway);
 const dbStatusA=await e.call('private.status_candidate_competency_test',[digestA],gateway);
 const dbStatusB=await e.call('private.status_candidate_competency_test',[digestB],gateway);
 assert.equal(dbStatusA.attemptId??dbStatusA.attempt_id,attemptA.id);
 assert.equal(dbStatusB.attemptId??dbStatusB.attempt_id,attemptB.id);
 assert.equal(JSON.stringify(dbStatusA).includes(attemptB.id),false);assert.equal(JSON.stringify(dbStatusA).includes(ANSWER_B),false);
 await assert.rejects(e.call('private.save_candidate_competency_test_draft',[digestA,'ZAPIS-A-DO-B',0,requestKey()],gateway),x=>typeof x.code==='string');
 await assert.rejects(e.call('private.status_candidate_competency_test',[hash('nieznana-sesja')],gateway),x=>typeof x.code==='string');
 gateway.release?.();
 await e.h.asAdmin();
 const rowsB=await attempt(fB);
 assert.equal(rowsB.length,1);assert.equal(rowsB[0].work_sample,ANSWER_B);
 assert.equal((await attempt(fA))[0].work_sample,'Plan kandydata A, fikcyjny.');
 assert.equal((await e.db.query("select count(*)::int n from public.competency_test_attempts where work_sample like '%ZAPIS-%'")).rows[0].n,0,'no foreign or mixed write landed anywhere');

 // NEGATIVE PROOF: the same detectors do flag a leak when one exists, so the "false" assertions above are not vacuous.
 assert.equal(leaks(readB,MARK_B),true,'detector sees B marker in B own response');
 assert.equal(leaks(await as(sB,'status'),'attemptId'),true);
 assert.notEqual(attemptA.id,attemptB.id,'identity check would fail if both candidates shared one attempt');
 assert.equal(JSON.stringify(dbStatusB).includes(attemptB.id),true,'DB check sees B id in B own status');
 assert.notEqual(await snapshotB(),beforeB,'snapshot detector notices when B state changes (B submitted)');
});
