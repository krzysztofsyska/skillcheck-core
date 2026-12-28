import type { SharedRateLimiter } from './competency-broker-limiter.ts';
import { verifyCompetencyGateway } from './competency-broker-role.ts';
import { competencyDiagnosticDetail, tagCompetencyDiagnostic } from './competency-broker-diagnostics.ts';
import type { CompetencyGatewayPool } from './competency-attempt-broker-runtime.ts';

const DATABASE_MINUTE='floor(extract(epoch from pg_catalog.clock_timestamp())/60)::bigint::text';
// The outer select reads the clock only after the materialized call has returned.
const CONSUME=`with attempt as materialized (select private.consume_competency_rate_limit($1,$2) as allowed)
 select allowed,${DATABASE_MINUTE} as minute from attempt`;
// A second minute change within one request would take a full minute, far above the statement timeout.
const MAX_ATTEMPTS=2;

function databaseMinute(value:unknown):number {
 const minute=typeof value==='string'&&/^\d+$/.test(value)?Number(value):NaN;
 if(!Number.isSafeInteger(minute))throw new Error('Invalid rate limiter clock');
 return minute;
}

/**
 * Shared atomic database counter. No IP, capability or candidate data enters it.
 * The window comes from the database clock, never from the application. The RPC
 * returns the same false for a stale window and for an exhausted limit, and counts
 * nothing in either case: false in an unchanged minute is a real refusal, false
 * after a minute change is asked once more in the new minute.
 */
export function createPostgresSharedLimiter(pool:CompetencyGatewayPool,expectedUser:string):SharedRateLimiter {
 return {async consume(sourceFor) {
  if(pool.waitingCount>=4)throw tagCompetencyDiagnostic(new Error('Limiter backpressure'),'pool_backpressure');
  let client;
  try{client=await pool.connect();}
  catch{throw tagCompetencyDiagnostic(new Error('Shared limiter unavailable'),'connect');}
  let destroy=false;
  try {
   await verifyCompetencyGateway(client,expectedUser,{postgresLimiter:true});
   await client.query('begin');
   await client.query('set local role competency_test_gateway');
   let minute=databaseMinute((await client.query(`select ${DATABASE_MINUTE} as minute`)).rows[0]?.minute);
   let allowed=false;
   for(let attempt=0;attempt<MAX_ATTEMPTS&&!allowed;attempt++){
    const sourceHmac=sourceFor(minute);
    if(!/^[a-f0-9]{64}$/.test(sourceHmac))throw new Error('Invalid rate limit context');
    const row=(await client.query(CONSUME,[sourceHmac,minute])).rows[0];
    if(typeof row?.allowed!=='boolean')throw new Error('Invalid rate limiter response');
    allowed=row.allowed;
    const after=databaseMinute(row.minute);
    if(after===minute)break;
    minute=after;
   }
   await client.query('commit');return allowed;
  }catch(error){
   destroy=true;try{await client.query('rollback');}catch{/* discard */}
   throw tagCompetencyDiagnostic(new Error('Shared limiter unavailable'),competencyDiagnosticDetail(error)??'rpc');
  }finally{client.release(destroy);}
 }};
}
