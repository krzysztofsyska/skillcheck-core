import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {randomUUID} from 'node:crypto';
import {startCompetencyHttps} from './helpers/competency-broker-harness.mjs';
import {GET} from '../app/zadanie-kompetencyjne/route.ts';

test('B3 Chromium over real HTTPS: refresh, rotated link and second test retain safe HttpOnly session behavior',async t=>{
 const e=await startCompetencyHttps(t);
 const f=await e.seed({duration:180});
 const grant=await e.issue(f);
 const browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 t.after(async()=>browser.close());
 const context=await browser.newContext({ignoreHTTPSErrors:true,serviceWorkers:'block'});
 const page=await context.newPage(),requests=[],errors=[];
 page.on('pageerror',error=>errors.push(error.name));
 page.on('request',request=>requests.push({url:request.url().split('#')[0],method:request.method()}));
 const openGrant=async token=>{
  // A fragment-only goto on this path is a same-document navigation. Visit a
  // fresh document without replacing the browser context or clearing cookies.
  await page.goto('about:blank');
  const [exchange]=await Promise.all([
   page.waitForResponse(reply=>reply.url()===e.origin+'/api/competency/attempt' &&
    reply.request().method()==='POST' && reply.request().postDataJSON()?.operation==='exchange',
    {timeout:15000}),
   page.goto(e.origin+'/__sc014_b3_isolated_harness__#grant='+token,{waitUntil:'domcontentloaded'})
  ]);
  assert.equal(exchange.status(),200,'new document must complete a fresh successful grant exchange');
 };
 await openGrant(grant.token);
 await page.waitForFunction(()=>document.body.dataset.state==='not_started',{timeout:15000});
 assert.equal(await page.evaluate(()=>window.__b3.scrubbedBeforeHydration),true);
 assert.equal(new URL(page.url()).hash,'');
 assert.ok(!page.url().includes(grant.token),'the fragment has been removed');
 assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
 const cookies=await context.cookies(); // Path-scoped cookies are absent from the root URL filter.
 const session=cookies.find(c=>c.name==='__Secure-sc014_b3_session');
 assert.ok(session,'browser accepted Secure session cookie over actual TLS');
 assert.equal(session.secure,true);assert.equal(session.httpOnly,true);
 assert.equal(session.sameSite,'Strict');assert.equal(session.path,'/api/competency/attempt');
 assert.equal(cookies.some(c=>c.value===grant.token),false,'grant secret cannot be a cookie');
 const init=cookies.find(c=>c.name==='__Secure-sc014_b3_preflight');
 assert.ok(!init,'preflight cookie cleared after exchange');
 const pre=await page.evaluate(()=>window.__b3.initial);
 assert.equal(pre.status,200);assert.equal(pre.data.state,'not_started');
 assert.equal(JSON.stringify(pre).includes('Poufny tytuł'),false);
 await page.reload({waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>document.body.dataset.state==='not_started',{timeout:15000});
 assert.equal(new URL(page.url()).hash,'');
 assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
 // The harness intentionally provides only browser test interactions;
 // no public Next candidate page B4 exists.
 const started=await page.evaluate(()=>window.__b3.op('start',{requestKey:crypto.randomUUID()}));
 assert.equal(started.status,200);assert.equal(started.data.state,'in_progress');
 assert.equal(started.data.test.title,'Poufny tytuł zadania');
 assert.equal(started.data.test.criteria,undefined);
 const save=await page.evaluate(()=>window.__b3.op('save',{draft:'Syntetyczny draft',expectedVersion:0,requestKey:crypto.randomUUID()}));
 assert.equal(save.status,200);assert.equal(save.data.version,1);
 await page.reload({waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>document.body.dataset.state==='in_progress',{timeout:15000});
 const resumed=await page.evaluate(()=>window.__b3.initial);
 assert.equal(resumed.data.draft.text,'Syntetyczny draft');
 assert.equal(resumed.data.deadlineAt,started.data.deadlineAt);
 // The recruiter rotates an issued link while this browser still has its old
 // HttpOnly cookie. The new link restores the existing attempt, not a retry.
 await e.h.asUser(f.owner);
 const rotated=await e.call('public.rotate_competency_test_grant',[grant.grantId,grant.revision,randomUUID()]);
 assert.equal((await page.evaluate(()=>window.__b3.op('inspect'))).status,404);
 assert.equal((await context.cookies()).find(c=>c.name==='__Secure-sc014_b3_session').value,session.value);
 await openGrant(rotated.token);
 await page.waitForFunction(()=>document.body.dataset.state==='in_progress',{timeout:15000});
 const afterRotation=await page.evaluate(()=>window.__b3.initial);
 assert.equal(afterRotation.status,200);
 assert.equal(afterRotation.data.attemptId,started.data.attemptId);
 assert.equal(afterRotation.data.deadlineAt,started.data.deadlineAt);
 assert.equal(afterRotation.data.draft.text,'Syntetyczny draft');
 const rotatedCookie=(await context.cookies()).find(c=>c.name==='__Secure-sc014_b3_session');
 assert.notEqual(rotatedCookie.value,session.value);assert.equal(rotatedCookie.httpOnly,true);
 for(const rejectedToken of [grant.token,rotated.token,'0'.repeat(64)]) {
  const denied=await page.evaluate(token=>window.__b3.op('exchange',{token}),rejectedToken);
  assert.equal(denied.status,404,'old, already exchanged and unknown tokens remain unusable');
  assert.equal((await context.cookies()).find(c=>c.name==='__Secure-sc014_b3_session').value,rotatedCookie.value,
   'failed new-link exchange preserves the working cookie');
 }
 assert.equal((await page.evaluate(()=>window.__b3.op('inspect'))).status,200);
 const receipt=await page.evaluate(()=>window.__b3.op('submit',{answer:{workSample:'Plan wdrożenia i komunikacji.'},requestKey:crypto.randomUUID()}));
 assert.equal(receipt.status,200);assert.deepEqual(Object.keys(receipt.data).sort(),['attemptId','state']);
 await page.reload({waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>document.body.dataset.state==='submitted',{timeout:15000});
 const status=await page.evaluate(()=>window.__b3.op('status'));
 assert.equal(status.status,200);
 assert.deepEqual(status.data,receipt.data);
 assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
 const second=await e.seed(),secondGrant=await e.issue(second);
 await openGrant(secondGrant.token);
 await page.waitForFunction(()=>document.body.dataset.state==='not_started',{timeout:15000});
 const secondView=await page.evaluate(()=>window.__b3.initial);
 assert.equal(secondView.status,200);
 assert.equal(secondView.data.revisionId,second.definitionId);
 assert.notEqual((await context.cookies()).find(c=>c.name==='__Secure-sc014_b3_session').value,rotatedCookie.value);
 await page.reload({waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>document.body.dataset.state==='not_started',{timeout:15000});
 assert.equal((await page.evaluate(()=>window.__b3.initial)).data.revisionId,second.definitionId);
 assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
 assert.ok(requests.every(x=>[grant.token,rotated.token,secondGrant.token,'#grant='].every(secret=>!x.url.includes(secret))));
 assert.deepEqual(errors,[],'browser page errors');
});

// SC-014ah: the real candidate document with its real CSP in Chromium. Only the attempt API is replaced (synthetic data).
async function candidatePage(t,{state='not_started'}={}){
 for(const [key,value] of Object.entries({VERCEL_ENV:'preview',COMPETENCY_BROKER_ENABLED:'true',COMPETENCY_CANDIDATE_PREVIEW:'true'})){
  const old=process.env[key];process.env[key]=value;
  t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
 }
 const browser=await chromium.launch({headless:true,executablePath:process.env.SKILLCHECK_TEST_CHROME,args:['--no-sandbox']});
 t.after(()=>browser.close());
 const page=await browser.newPage(),origin='https://candidate.test',url=origin+'/zadanie-kompetencyjne';
 const server={state,draft:{text:'',version:0},fail:null,hold:null,submits:0},urls=[],logs=[];
 page.on('console',entry=>logs.push(entry.text()));page.on('pageerror',error=>logs.push(error.message));
 page.on('request',request=>urls.push(request.url()));
 await page.route('**/*',async route=>{
  const request=route.request();
  if(request.url()===url){
   const reply=GET(new Request(url));
   return route.fulfill({status:reply.status,headers:Object.fromEntries(reply.headers),body:await reply.text()});
  }
  if(request.url()!==origin+'/api/competency/attempt')return route.fulfill({status:404});
  const body=request.postDataJSON(),op=body.operation;
  if(op==='bootstrap')return route.fulfill({json:{csrf:'synthetic'}});
  if(op==='submit')server.submits++;
  if(op==='save'||op==='submit'){
   await server.hold;
   if(server.fail==='network')return route.abort();
   if(server.fail)return route.fulfill({status:server.fail});
  }
  if(server.state==='expired')return route.fulfill({status:404});
  if(op==='save'){server.draft={text:body.draft,version:server.draft.version+1};return route.fulfill({json:{version:server.draft.version}});}
  if(op==='start')server.state='in_progress';
  if(op==='submit')server.state='submitted';
  return route.fulfill({json:server.state==='in_progress'?{state:'in_progress',deadlineAt:new Date(Date.now()+900000).toISOString(),
   test:{title:'Plan',instructions:'Przygotuj plan.',expectedOutput:'Plan.'},draft:server.draft}:{state:server.state,durationMinutes:15}});
 });
 const ready=()=>page.waitForFunction(()=>!document.getElementById('message').textContent.startsWith('Sprawdzamy'));
 await page.goto(url);await ready();
 return {page,server,urls,logs,url,answer:page.getByLabel('Twoja odpowiedź'),status:page.locator('#unsaved'),
  click:name=>page.getByRole('button',{name}).click(),
  // Tries to refresh. Answers a leave question with "stay"; returns whether there was one.
  async asks(){
   let stay,leave;
   const outcome=new Promise((resolve,reject)=>{
    stay=dialog=>{const type=dialog.type();dialog.dismiss().then(()=>{assert.equal(type,'beforeunload');resolve(true);}).catch(reject);};
    leave=()=>resolve(false);
   });
   page.on('dialog',stay);page.on('load',leave);
   try{
    await page.evaluate(()=>{setTimeout(()=>location.reload(),0);});
    const asked=await outcome;if(!asked)await ready();
    return asked;
   }finally{page.off('dialog',stay);page.off('load',leave);}
  }};
}

test('SC-014ah Chromium: leaving asks only while answer text is not saved',async t=>{
 const c=await candidatePage(t);
 assert.equal(await c.asks(),false,'before the start');
 await c.click('Rozpocznij zadanie');await c.answer.click();
 assert.equal(await c.asks(),false,'nothing typed');
 await c.answer.click();
 await c.answer.pressSequentially('Pierwszy plan');
 assert.equal(await c.asks(),true,'typed');
 assert.match(await c.status.textContent(),/^Masz niezapisane zmiany/);
 assert.equal(await c.answer.inputValue(),'Pierwszy plan','staying keeps the text');
 let release;c.server.hold=new Promise(resolve=>{release=resolve;});
 await c.click('Zapisz szkic');
 assert.equal(await c.asks(),true,'save in progress');
 release();c.server.hold=null;
 await c.page.getByText('Szkic zapisany.').waitFor();
 assert.match(await c.status.textContent(),/^Brak niezapisanych zmian/);
 assert.equal(await c.asks(),false,'saved');
 assert.equal(await c.answer.inputValue(),'Pierwszy plan');
 await c.answer.click();await c.answer.press('End');
 await c.page.evaluate(()=>{window.changes=0;new MutationObserver(()=>window.changes++).observe(document.getElementById('unsaved'),{childList:true,characterData:true,subtree:true});});
 await c.answer.pressSequentially(' i termin');
 assert.equal(await c.page.evaluate(()=>window.changes),1,'one announcement, not one per keystroke');
 assert.equal(await c.asks(),true,'typed again');
 await c.click('Wyślij odpowiedź ostateczną');await c.click('Tak, wyślij');
 await c.page.getByText('Odpowiedź została przyjęta.').waitFor();
 assert.equal(await c.asks(),false,'submitted');
 assert.equal(await c.page.evaluate(()=>localStorage.length+sessionStorage.length),0);
 assert.ok(c.urls.every(url=>url===c.url||url==='https://candidate.test/api/competency/attempt'),'no answer in an address');
 assert.deepEqual(c.logs,[],'no script or CSP error and no answer in the console');
});

for(const fail of [503,409,'network'])test('SC-014ah Chromium: failed save ('+fail+') keeps the question until the candidate decides to leave',async t=>{
 const c=await candidatePage(t);
 await c.click('Rozpocznij zadanie');await c.answer.click();await c.answer.pressSequentially('Plan');
 c.server.fail=fail;await c.click('Zapisz szkic');
 await c.page.getByLabel('Twoja zachowana odpowiedź').waitFor();
 assert.equal(await c.asks(),true);
 assert.match(await c.status.textContent(),/^Nie mamy potwierdzenia/);
 assert.equal(await c.page.getByLabel('Twoja zachowana odpowiedź').inputValue(),'Plan');
 // Agreeing to leave gives the refresh the message asks for.
 c.page.once('dialog',dialog=>dialog.accept());
 await c.page.reload();await c.answer.waitFor();
 assert.equal(await c.answer.inputValue(),'');
 assert.equal(await c.asks(),false);
});

for(const state of ['submitted','expired'])test('SC-014ah Chromium: a page opened after the attempt is '+state+' never asks',async t=>{
 const c=await candidatePage(t,{state});
 await c.page.locator('h1').click();
 assert.equal(await c.asks(),false);
});

for(const [name,other,text] of [
 ['a newer draft',server=>{server.draft={text:'Nowszy plan z innej karty',version:server.draft.version+1};},'W innej karcie lub oknie zapisano'],
 ['a submission',server=>{server.state='submitted';},'Nie wysłaliśmy tekstu z tej karty'],
])test('SC-014ak Chromium: '+name+' from another tab stops the submission and keeps the text',async t=>{
 const c=await candidatePage(t);
 await c.click('Rozpocznij zadanie');await c.answer.click();await c.answer.pressSequentially('Starszy plan');
 await c.click('Zapisz szkic');await c.page.getByText('Szkic zapisany.').waitFor();
 other(c.server);
 await c.click('Wyślij odpowiedź ostateczną');await c.click('Tak, wyślij');await c.page.getByText(text).waitFor();
 assert.equal(c.server.submits,0);
 assert.equal(await c.page.getByText('Odpowiedź została przyjęta.').isVisible(),false);
 assert.equal(await c.page.getByLabel('Twoja zachowana odpowiedź').inputValue(),'Starszy plan');
 assert.equal(await c.asks(),true,'the older text is still only here');
 assert.ok(c.urls.every(url=>url===c.url||url==='https://candidate.test/api/competency/attempt'),'no answer in an address');
 assert.deepEqual(c.logs,[],'no script or CSP error and no answer in the console');
});

test('SC-014al Chromium: submitting needs a confirmation, and going back sends nothing',async t=>{
 const c=await candidatePage(t),confirm=c.page.getByRole('button',{name:'Tak, wyślij'});
 let calls=0;c.page.on('request',()=>calls++);
 const focus=()=>c.page.evaluate(()=>document.activeElement.id);
 await c.click('Rozpocznij zadanie');await c.answer.click();await c.answer.pressSequentially('Plan');
 await c.click('Zapisz szkic');await c.page.getByText('Szkic zapisany. Odpowiedź nie jest jeszcze wysłana.').waitFor();
 const before=calls,ask=c.page.getByRole('button',{name:'Wyślij odpowiedź ostateczną'});
 assert.equal(await confirm.isVisible(),false);
 await ask.dblclick();
 assert.equal(await c.page.getByRole('group',{name:'Wysłać odpowiedź?'}).isVisible(),true);
 assert.equal(await focus(),'confirmation');
 await c.page.keyboard.press('Enter');
 await c.click('Wróć do odpowiedzi');
 assert.equal(await confirm.isVisible(),false);
 assert.equal(await focus(),'answer');
 assert.equal(await c.answer.inputValue(),'Plan');
 // The keyboard: Enter on the submit button, repeated, still only asks.
 await ask.focus();await c.page.keyboard.press('Enter');await c.page.keyboard.press('Enter');
 assert.equal(await confirm.isVisible(),true);
 await c.answer.press('End');await c.answer.pressSequentially(' i termin');
 assert.equal(await confirm.isVisible(),false,'an edited answer needs a new confirmation');
 assert.equal(calls,before,'nothing sent so far');
 await ask.click();await confirm.dblclick();
 await c.page.getByText('Odpowiedź została przyjęta.').waitFor();
 assert.equal(c.server.submits,1);
 assert.equal(await c.asks(),false);
 assert.deepEqual(c.logs,[],'no script or CSP error');
});
