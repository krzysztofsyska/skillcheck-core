import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:https';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {chromium} from 'playwright';
import {activeBoot,users,observations} from './helpers/competency-active-fixture.mjs';
import {tlsFixture} from './helpers/competency-broker-harness.mjs';
import {createCompetencyBroker,B3_ENDPOINT} from '../lib/competency-attempt-broker.ts';
import {GET} from '../app/zadanie-kompetencyjne/route.ts';
import {competencyReport,parseCompetencyAccess} from '../lib/competency-staff.ts';

const path='/zadanie-kompetencyjne';
const textNotAvailable='Zadanie nie jest teraz dostępne. Napisz do osoby, która przysłała link.';
const textNotSaved='Zadanie nie jest teraz dostępne i tej zmiany nie zapisano. Skopiuj swoją odpowiedź i napisz do osoby, która przysłała link.';
const textUsedLink='Ten link nie działa albo był już użyty. Jeśli otwierasz go ponownie w tej samej przeglądarce, odśwież stronę, aby wrócić do zadania. Jeśli to nie pomoże, napisz do osoby, która przysłała link.';

// Serves the real candidate route and broker over HTTPS and opens a Chromium page on it. The broker reads the shared DB connection, so the caller sets the gateway role first.
async function candidatePage(t,e){
 for(const [key,value] of Object.entries({VERCEL_ENV:'preview',COMPETENCY_BROKER_ENABLED:'true',COMPETENCY_CANDIDATE_PREVIEW:'true'})){
  const old=process.env[key];process.env[key]=value;t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
 }
 let broker,origin;
 const server=createServer(tlsFixture(t),async(req,res)=>{
  try{
   const request=new Request(origin+req.url,{method:req.method,headers:req.headers,...(req.method==='POST'?{body:req,duplex:'half'}:{})});
   const reply=req.url===path?GET(request):req.url===B3_ENDPOINT?await broker(request):new Response(null,{status:404});
   for(const [key,value] of reply.headers)if(key!=='set-cookie')res.setHeader(key,value);
   res.setHeader('set-cookie',reply.headers.getSetCookie());res.writeHead(reply.status).end(await reply.text());
  }catch{res.writeHead(500).end();}
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>{server.closeAllConnections();server.close();});
 origin='https://127.0.0.1:'+server.address().port;
 broker=createCompetencyBroker({enabled:true,expectedOrigin:origin,csrfKey:randomBytes(32),sourceKey:randomBytes(32),
  trustedSource:()=> '127.0.0.1',
  limiter:{consume:(sourceFor,window)=>e.call('private.consume_competency_rate_limit',[sourceFor(window),window])},
  acquire:async()=>({query:(sql,values)=>e.db.query(sql,values),release(){}})});
 const browser=await chromium.launch({headless:true,executablePath:process.env.SKILLCHECK_TEST_CHROME});t.after(()=>browser.close());
 const page=await browser.newPage({ignoreHTTPSErrors:true});
 return {origin,page};
}

test('C1-C3 synthetic journey: server-authorized work and draft recovery despite a fast device clock',async t=>{
 const e=await activeBoot(t,{fullChain:true}),{db,h,call}=e;
 const f=await e.seed();await h.asAdmin();
 await db.query("insert into public.company_members(company_id,user_id,role) values($1,$2,'recruiter')",[f.companyId,users.recruiter]);
 await h.asUser(users.recruiter);
 const g=await call('public.create_competency_test_grant',[f.application.id,f.definitionId,new Date(Date.now()+3600000).toISOString(),randomUUID()]);
 await e.asGateway();
 const {origin,page}=await candidatePage(t,e);
 // The immutable exercise lasts 60 minutes. A clock two hours ahead used to
 // hide an otherwise valid server response, including its recovered draft.
 await page.addInitScript(()=>{const now=Date.now.bind(Date);Date.now=()=>now()+2*60*60*1000;});
 await page.goto(origin+'/zadanie-kompetencyjne#grant='+g.token);
 const started=page.waitForResponse(r=>r.request().postDataJSON()?.operation==='start');
 await page.getByRole('button',{name:'Rozpocznij zadanie'}).click();assert.equal(new URL(page.url()).hash,'');
 const active=await(await started).json();
 assert.equal(active.state,'in_progress');
 assert.ok(await page.evaluate(()=>Date.now())>Date.parse(active.deadlineAt),'device considers the valid server deadline past');
 const answer='Plan wdrożenia obejmuje terminy i komunikację.';
 await page.getByLabel('Twoja odpowiedź').fill(answer);await page.getByRole('button',{name:'Zapisz szkic'}).click();
 await page.getByText('Szkic zapisany.').waitFor();await page.reload();
 await page.getByLabel('Twoja odpowiedź').waitFor();assert.equal(await page.getByLabel('Twoja odpowiedź').inputValue(),answer);
 const sent=page.waitForResponse(r=>r.request().postDataJSON()?.operation==='submit');
 await page.getByRole('button',{name:'Wyślij odpowiedź ostateczną'}).click();
 await page.getByRole('button',{name:'Tak, wyślij'}).click();const {attemptId}=await(await sent).json();
 await page.getByText('Odpowiedź została przyjęta.').waitFor();
 await h.asUser(users.recruiter);
 assert.equal(parseCompetencyAccess(await call('public.list_competency_test_access',[f.application.id])).access[0].state,'submitted');
 await call('public.save_competency_test_review',[attemptId,0,JSON.stringify(observations)]);
 const response=await call('public.read_competency_test_response',[attemptId]);
 const report=competencyReport(response,{companyId:f.companyId,recruitmentId:f.recruitment.id,applicationId:f.application.id},attemptId,f.definitionId,f.definition);
 assert.equal(report.answer,answer);assert.equal(report.confirmed[0].evidence,'Plan');assert.deepEqual(report.missing,['Komunikacja']);assert.equal(report.review.score,null);
 await h.asUser(users.otherOwner);await assert.rejects(call('public.read_competency_test_response',[attemptId]),e=>['42501','PT404'].includes(e.code));
});

test('candidate page after removal from the shortlist, re-adding and a used link', async t=>{
 const e=await activeBoot(t,{fullChain:true}),{db,h,call}=e;
 const f=await e.seed();await h.asAdmin();
 await db.query("insert into public.company_members(company_id,user_id,role) values($1,$2,'recruiter')",[f.companyId,users.recruiter]);
 await h.asUser(users.recruiter);
 const g=await call('public.create_competency_test_grant',[f.application.id,f.definitionId,new Date(Date.now()+3600000).toISOString(),randomUUID()]);
 await e.asGateway();
 const {origin,page}=await candidatePage(t,e);
 const message=()=>page.locator('#message').textContent();
 await page.goto(origin+path+'#grant='+g.token);
 await page.getByRole('button',{name:'Rozpocznij zadanie'}).click();
 const saved='Szkic zapisany przed usunięciem z listy.';
 await page.getByLabel('Twoja odpowiedź').fill(saved);await page.getByRole('button',{name:'Zapisz szkic'}).click();
 await page.getByText('Szkic zapisany.').waitFor();
 // The shortlist removal only sets removed_at; the gateway role must be restored for the candidate's requests.
 await h.asUser(f.owner);await h.remove(f.shortlistId);await e.asGateway();
 const typed='Nowa treść wpisana po usunięciu z listy.';
 await page.getByLabel('Twoja odpowiedź').fill(typed);await page.getByRole('button',{name:'Zapisz szkic'}).click();
 await page.getByText(textNotSaved).waitFor();
 assert.equal(await message(),textNotSaved);
 assert.equal(await page.getByLabel('Twoja zachowana odpowiedź').inputValue(),typed);
 await page.reload();
 await page.getByText(textNotAvailable).waitFor();
 assert.equal(await message(),textNotAvailable);
 assert.equal(await page.getByLabel('Twoja odpowiedź').isVisible(),false);
 // A new active entry for the same application: the draft written before removal is still there.
 await h.asUser(f.owner);f.shortlistId=await h.add(f);await e.asGateway();
 await page.reload();
 await page.getByLabel('Twoja odpowiedź').waitFor();
 assert.equal(await page.getByLabel('Twoja odpowiedź').inputValue(),saved);
 // Opening the used link again in this browser: navigate away first, a fragment-only goto is same-document.
 await page.goto('about:blank');
 await page.goto(origin+path+'#grant='+g.token);
 await page.waitForFunction(text=>document.getElementById('message').textContent===text,textUsedLink);
 assert.equal(await message(),textUsedLink);
 await page.reload();
 await page.getByLabel('Twoja odpowiedź').waitFor();
 assert.equal(await page.getByLabel('Twoja odpowiedź').inputValue(),saved);
});
