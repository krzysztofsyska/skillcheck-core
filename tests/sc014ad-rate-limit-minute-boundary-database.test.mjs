// SC-014ad (#1008): the real limiter function, gateway login and privilege audit at a minute boundary.
import test from 'node:test';
import assert from 'node:assert/strict';
import {activeBoot} from './helpers/competency-active-fixture.mjs';
import {createPostgresSharedLimiter} from '../lib/competency-postgres-limiter.ts';
import {controlDatabaseClock,gatewayPool,limitedBroker,endOf,MINUTE,LAST_MINUTE_OF_HOUR} from './helpers/competency-minute-boundary.mjs';

test('SC-014ad: the database minute decides, one request counts once and the limits stay',async t=>{
 assert.equal(process.env.SC_WER_PGLITE_PATH,undefined,'Native independent connections required');
 let close=async()=>{};t.after(()=>close());
 const e=await activeBoot(t,{fullChain:true}),{db,h}=e;await h.asAdmin();
 const clock=await controlDatabaseClock(db),gateway=await gatewayPool(e),{pool,user}=gateway;close=gateway.close;
 const limiter=createPostgresSharedLimiter(pool,user);
 const ask=(app=MINUTE)=>limitedBroker(limiter,{now:()=>endOf(app)})();
 const row=async()=>{const r=(await db.query('select window_id,total,sources from competency_runtime.rate_window')).rows[0];
  return r&&{window:Number(r.window_id),total:r.total,sources:Object.values(r.sources)};};
 const clear=()=>db.query('delete from competency_runtime.rate_window');
 const before=endOf(MINUTE),after=before+1,next=MINUTE+1;
 // Clock reads of one question: 1 the limiter, 2 the function, 3 the function after its row lock, 4 the limiter again.
 const boundary=[['before the request',after],['before the function checks the minute',{1:before,2:after}],
  ['after the row lock',{1:before,3:after}]];

 for(const [name,plan] of boundary) await t.test(`minute change ${name}: served, counted once`,async()=>{
  await clear();await clock.set(plan);
  assert.equal(await ask(),200);assert.deepEqual(await row(),{window:next,total:1,sources:[1]});
 });

 for(const [name,plan] of boundary) await t.test(`minute change ${name}: exhausted limits still refuse`,async()=>{
  await clear();await clock.set(after);
  for(let i=0;i<15;i++)assert.equal(await ask(next),200);
  await clock.set(plan);assert.equal(await ask(),429);assert.ok(await clock.reads()<=7,'at most two questions');
  assert.deepEqual(await row(),{window:next,total:15,sources:[15]});
  await db.query("update competency_runtime.rate_window set total=300,sources='{}'");
  await clock.set(plan);assert.equal(await ask(),429);assert.deepEqual(await row(),{window:next,total:300,sources:[]});
 });

 await t.test('an exhausted limit within one minute is refused after one question',async()=>{
  await clear();await clock.set(before);
  for(let i=0;i<15;i++)assert.equal(await ask(),200);
  await clock.set(before);assert.equal(await ask(),429);assert.equal(await clock.reads(),4);
  assert.deepEqual(await row(),{window:MINUTE,total:15,sources:[15]});
  // The same refusal, but the minute ends right after it: the new minute has its own budget.
  await clock.set({1:before,4:after});assert.equal(await ask(),200);
  assert.deepEqual(await row(),{window:next,total:1,sources:[1]});
 });

 await t.test('a new hour does not give one source a second budget',async()=>{
  await clear();const hour=LAST_MINUTE_OF_HOUR+1;await clock.set(endOf(LAST_MINUTE_OF_HOUR)+1);
  for(let i=0;i<8;i++)assert.equal(await ask(hour),200);
  for(let i=0;i<7;i++)assert.equal(await ask(LAST_MINUTE_OF_HOUR),200);
  assert.deepEqual(await row(),{window:hour,total:15,sources:[15]});
  assert.equal(await ask(LAST_MINUTE_OF_HOUR),429);
 });

 await t.test('requests waiting for the row across the boundary share one budget of the new minute',async()=>{
  await clear();await clock.set(before);assert.equal(await ask(),200);
  const rival=await e.connect();await rival.exec('begin');
  await rival.query('select 1 from competency_runtime.rate_window for update');
  let replies;
  try{
   replies=Promise.all(Array.from({length:4},()=>ask()));
   const deadline=Date.now()+2800;
   for(let waiting=0;waiting<4;){
    assert.ok(Date.now()<deadline,'all requests must reach the row lock');
    waiting=(await db.query("select count(*)::int n from pg_stat_activity where usename=$1 and wait_event_type='Lock'",[user])).rows[0].n;
   }
   await clock.set(after);
  }finally{await rival.exec('rollback');}
  assert.deepEqual(await replies,Array(4).fill(200));
  assert.deepEqual(await row(),{window:next,total:4,sources:[4]});
  for(let i=0;i<11;i++)assert.equal(await ask(next),200);
  assert.equal(await ask(next),429);
 });

 await t.test('a limiter that cannot get the row refuses with 503 and counts nothing',async()=>{
  await clear();await clock.set(after);assert.equal(await ask(),200);
  const rival=await e.connect();await rival.exec('begin');
  await rival.query('select 1 from competency_runtime.rate_window for update');
  try{assert.equal(await ask(),503);}finally{await rival.exec('rollback');}
  assert.deepEqual(await row(),{window:next,total:1,sources:[1]});
 });
});
