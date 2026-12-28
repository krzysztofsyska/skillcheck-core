import {randomBytes,randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {createCompetencyBroker,B3_ENDPOINT} from '../../lib/competency-attempt-broker.ts';

export const SOURCE_IP='203.0.113.77';
/** 2026-12-28 12:59 UTC: the next minute also starts a new hour, so the source HMAC changes too. */
export const LAST_MINUTE_OF_HOUR=Date.UTC(2026,11,28,12,59)/60000;
/** An ordinary minute change inside one hour. */
export const MINUTE=LAST_MINUTE_OF_HOUR-30;
/** The last instant before the given minute ends. */
export const endOf=minute=>(minute+1)*60000-1;

/**
 * The real broker with a controlled application clock. `bootstrap` passes the limiter and
 * needs no gateway query, so the status shows only the limiter's answer: 200, 429 or 503.
 */
export function limitedBroker(limiter,{now,onUnavailable,sourceKey=Buffer.alloc(32,19)}){
 const origin='https://candidate.test';
 const broker=createCompetencyBroker({enabled:true,expectedOrigin:origin,csrfKey:Buffer.alloc(32,17),sourceKey,limiter,
  now,onUnavailable,maxInFlight:64,trustedSource:()=>SOURCE_IP,acquire:async()=>{throw Error('unused');}});
 return async()=>(await broker(new Request(origin+B3_ENDPOINT,{method:'POST',
  headers:{origin,'content-type':'application/json','x-sc014-intent':'bootstrap'},body:'{"operation":"bootstrap"}'}))).status;
}

/**
 * Replaces the clock of ONE disposable database, before the limiter function first runs in it.
 * `plan` maps the number of a clock read to the time shown from that read on.
 */
export async function controlDatabaseClock(db){
 await db.exec(`create schema test_clock;
 create sequence test_clock.reads;
 create table test_clock.plan(from_read bigint primary key,at timestamptz not null);
 alter function pg_catalog.clock_timestamp() rename to real_clock_timestamp;
 create function pg_catalog.clock_timestamp() returns timestamptz language plpgsql volatile security definer set search_path='' as $$
 declare n bigint:=nextval('test_clock.reads');
 begin return (select p.at from test_clock.plan p where p.from_read<=n order by p.from_read desc limit 1);end;$$;
 grant execute on function pg_catalog.clock_timestamp() to public;`);
 return {
  async set(plan){
   const steps=typeof plan==='number'?{1:plan}:plan;
   await db.query(`with gone as (delete from test_clock.plan where not from_read=any($1::bigint[]))
    insert into test_clock.plan select * from unnest($1::bigint[],$2::timestamptz[])
    on conflict (from_read) do update set at=excluded.at`,
    [Object.keys(steps),Object.values(steps).map(ms=>new Date(ms).toISOString())]);
   await db.query("select setval('test_clock.reads',1,false)");
  },
  async reads(){return Number((await db.query('select case when is_called then last_value else 0 end n from test_clock.reads')).rows[0].n);}
 };
}

/**
 * A real restricted gateway LOGIN with its own pool, as the deployed broker uses. The role is
 * cluster-wide: register `close` with t.after BEFORE activeBoot, whose own hook ends the connections.
 */
export async function gatewayPool(e){
 const user='competency_gateway_ad_'+randomUUID().replaceAll('-','').slice(0,16),password=randomBytes(24).toString('hex');
 await e.db.exec(`create role ${user} login password '${password}' nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls;
 grant competency_test_gateway to ${user} with admin false,inherit false,set true;
 alter role ${user} set log_parameter_max_length=0;alter role ${user} set log_parameter_max_length_on_error=0;`);
 const url=new URL(e.databaseUrl(e.name));url.username=user;url.password=password;
 const pool=new Pool({connectionString:url.href,max:4,connectionTimeoutMillis:5000,
  options:'-c statement_timeout=5000 -c lock_timeout=3000 -c idle_in_transaction_session_timeout=8000'});
 pool.on('error',()=>{});
 return {pool,user,close:async()=>{await pool.end();await e.db.exec(`drop role ${user}`);}};
}
