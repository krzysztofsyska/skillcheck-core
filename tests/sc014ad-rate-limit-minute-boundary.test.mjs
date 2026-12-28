// SC-014ad (#1008): a minute change between the application and the database is not a rate-limit refusal.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {createPostgresSharedLimiter} from '../lib/competency-postgres-limiter.ts';
import {createRedisRestLimiter} from '../lib/competency-broker-limiter.ts';
import {logCompetencyBrokerUnavailable} from '../lib/competency-broker-diagnostics.ts';
import {limitedBroker,endOf,MINUTE,LAST_MINUTE_OF_HOUR,SOURCE_IP} from './helpers/competency-minute-boundary.mjs';

const user='competency_gateway_sentinel';
const identity=login=>({role_name:login?user:'competency_test_gateway',is_login:login,rolcanlogin:login,owned_objects:0,system_grants:0,
 memberships:login?1:0,gateway_memberships:login?1:0,forbidden_schemas:0,forbidden_relations:0,forbidden_sequences:0,forbidden_functions:0,
 installed_core_functions:6,installed_limiter_functions:1,allowed_functions:login?0:7,private_usage:!login,database_create:false});

/**
 * Stubbed client with the rules of private.consume_competency_rate_limit and a scripted clock:
 * `clock` lists the minutes of successive clock reads, the last one repeats.
 */
function database({clock,row={window:0,total:0,sources:{}},fail=()=>false}){
 const state={row,calls:[],reads:0,statements:[],released:[]};
 const read=()=>clock[Math.min(state.reads++,clock.length-1)];
 const consume=(source,requested)=>{
  if(requested!==read())return false;
  const current=read();
  if(requested!==current||state.row.window>current)return false;
  const row=state.row.window===current?state.row:{window:current,total:0,sources:{}},n=row.sources[source]??0;
  if(row.total>=300||n>=15)return false;
  state.row={window:current,total:row.total+1,sources:{...row.sources,[source]:n+1}};return true;
 };
 let before;
 const client={async query(sql,args){
  state.statements.push(sql);
  if(fail(sql,state))throw Error(`sentinel failure ${SOURCE_IP}`);
  if(sql.includes('log_statement'))return {rows:[{statements:'none',success_parameters:'0',error_parameters:'0'}]};
  if(sql.includes('pg_roles'))return {rows:[identity(true),identity(false)]};
  if(sql==='begin')before=state.row;
  if(sql==='rollback')state.row=before;
  if(sql.includes('consume_competency_rate_limit')){
   state.calls.push(args);const allowed=consume(...args);
   return {rows:[{allowed,...(/ as minute/.test(sql)?{minute:String(read())}:{})}]};
  }
  if(/ as minute/.test(sql))return {rows:[{minute:String(read())}]};
  return {rows:[]};
 },release(destroy){state.released.push(destroy);}};
 return {state,pool:{waitingCount:0,on(){},connect:async()=>client}};
}
async function run({app=MINUTE,...options}){
 const {state,pool}=database(options),lines=[],original=console.warn;
 console.warn=(...a)=>lines.push(a.join(' '));
 try{
  const status=await limitedBroker(createPostgresSharedLimiter(pool,user),{now:()=>endOf(app),onUnavailable:logCompetencyBrokerUnavailable})();
  return {status,state,lines,counted:Object.values(state.row.sources)};
 }finally{console.warn=original;}
}
const hourSource=minute=>createHmac('sha256',Buffer.alloc(32,19)).update('b3-source-hour-'+Math.floor(minute/60)+'\0'+SOURCE_IP).digest('hex');
const spent=(window,n=15,total=n)=>({window,total,sources:{[hourSource(window)]:n}});

for(const [name,clock] of [
 ['before the database is asked',[MINUTE+1]],
 ['between the clock read and the limiter',[MINUTE,MINUTE+1]],
 ['while the limiter waits for its row',[MINUTE,MINUTE,MINUTE+1]],
 ['while the database clock is behind the application',[MINUTE-1]],
 ['with an application clock two minutes behind',[MINUTE+2]]
])test(`a minute change ${name}: served and counted once in the database minute`,async()=>{
 const {status,state,counted,lines}=await run({clock});
 assert.equal(status,200);assert.equal(state.row.window,clock.at(-1));assert.equal(state.row.total,1);assert.deepEqual(counted,[1]);
 assert.ok(state.calls.length<=2);assert.deepEqual(state.released,[false]);assert.deepEqual(lines,[]);
});

test('an exhausted limit is refused after one question, for one source and in total',async()=>{
 for(const row of [spent(MINUTE),spent(MINUTE,0,300)]){
  const {status,state,lines}=await run({clock:[MINUTE],row});
  assert.equal(status,429);assert.equal(state.calls.length,1);assert.deepEqual(state.row,row);assert.deepEqual(lines,[]);
 }
});

test('a limit exhausted in the new minute is refused also at the boundary, after two questions at most',async()=>{
 for(const row of [spent(MINUTE+1),spent(MINUTE+1,0,300)]) for(const clock of [[MINUTE,MINUTE+1],[MINUTE,MINUTE,MINUTE+1]]){
  const {status,state}=await run({clock,row});
  assert.equal(status,429);assert.equal(state.calls.length,2);assert.deepEqual(state.row,row);
 }
});

test('a limit exhausted in the minute that has just ended does not refuse the new minute',async()=>{
 const {status,state}=await run({clock:[MINUTE,MINUTE,MINUTE,MINUTE+1],row:spent(MINUTE)});
 assert.equal(status,200);assert.equal(state.row.window,MINUTE+1);assert.equal(state.row.total,1);
});

test('a clock that never settles ends in a refusal after two questions and counts nothing',async()=>{
 const {status,state}=await run({clock:Array.from({length:50},(_,i)=>MINUTE+i)});
 assert.equal(status,429);assert.equal(state.calls.length,2);assert.equal(state.row.total,0);
});

test('a new hour does not give one source a second budget in the same minute',async()=>{
 const next=LAST_MINUTE_OF_HOUR+1;
 const served=await run({app:LAST_MINUTE_OF_HOUR,clock:[LAST_MINUTE_OF_HOUR,next]});
 assert.equal(served.status,200);assert.deepEqual(served.state.row.sources,{[hourSource(next)]:1},'counted under the HMAC of the counted hour');
 for(const clock of [[next],[LAST_MINUTE_OF_HOUR,next]]){
  const {status,state}=await run({app:LAST_MINUTE_OF_HOUR,clock,row:spent(next)});
  assert.equal(status,429);assert.deepEqual(state.row,spent(next));
 }
});

test('an unavailable limiter still refuses with 503, counts nothing and logs only a fixed code',async()=>{
 const consuming=sql=>sql.includes('consume_competency_rate_limit');
 for(const [name,fail] of [
  ['clock',sql=>/^select .* as minute$/.test(sql)],
  ['first question',consuming],
  ['second question',(sql,state)=>consuming(sql)&&state.calls.length===1],
  ['commit',sql=>sql==='commit']
 ]){
  const {status,state,lines}=await run({clock:[MINUTE,MINUTE+1],fail});
  assert.equal(status,503,name);assert.equal(state.row.total,0,name);assert.deepEqual(state.released,[true],name);
  assert.equal(state.statements.at(-1),'rollback',name);
  assert.deepEqual(lines,['{"event":"competency_broker_unavailable","reason":"limiter_unavailable","detail":"rpc"}'],name);
 }
});

test('only an HMAC and a minute reach the database, never the IP',async()=>{
 const {state}=await run({clock:[MINUTE,MINUTE+1]});
 for(const args of state.calls){assert.equal(args.length,2);assert.match(args[0],/^[a-f0-9]{64}$/);assert.ok(Number.isSafeInteger(args[1]));}
 assert.doesNotMatch(JSON.stringify(state.calls)+state.statements.join('\n'),new RegExp(SOURCE_IP.replaceAll('.','\\.')));
});

test('the Redis limiter keeps one question per request, the application minute and the same hourly HMAC',async()=>{
 for(const [result,expected] of [[1,200],[0,429]]){
  const sent=[];
  const limiter=createRedisRestLimiter('https://redis.invalid.example','fixture',async(_url,init)=>{sent.push(JSON.parse(init.body));return Response.json({result});});
  assert.equal(await limitedBroker(limiter,{now:()=>endOf(MINUTE)})(),expected);
  assert.equal(sent.length,1);assert.equal(sent[0][3],`sc014:b3:${MINUTE}:total`);
  assert.deepEqual(sent[0].slice(5,8),[hourSource(MINUTE),300,15]);
 }
});
