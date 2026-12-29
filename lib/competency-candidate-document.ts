// Isolated HTML document: no Next hydration, analytics, third-party assets or
// persistent browser storage. Only trusted, server-generated nonces enter HTML.
export function candidateDocument(nonce:string) {
  if(!/^[A-Za-z0-9+/]{24}$/.test(nonce)) throw new Error('Invalid nonce');
  return `<!doctype html><html lang="pl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Zadanie kompetencyjne</title>
<script nonce="${nonce}">(() => {
  let grant = location.hash.slice(1);
  const linked = grant !== '';
  history.replaceState(null,'',location.pathname);
  let csrf = '', busy = false, version = 0, deadline = 0, sending = false;
  // Last text the server confirmed as the draft; null when a save or submission ended without confirmation.
  let confirmed = '';
  const endpoint='/api/competency/attempt';
  const el=id=>document.getElementById(id);
  const failure=(status,operation)=>Object.assign(new Error(status),{operation});
  async function call(operation,fields={}) {
    const headers={'content-type':'application/json'};
    if(operation==='bootstrap') headers['x-sc014-intent']='bootstrap';
    else headers['x-sc014-csrf']=csrf;
    const response=await fetch(endpoint,{method:'POST',headers,credentials:'same-origin',cache:'no-store',
      redirect:'error',referrerPolicy:'no-referrer',body:JSON.stringify({operation,...fields})}).catch(()=>{throw failure('network',operation);});
    if(!response.ok) throw failure(String(response.status),operation);
    return response.json();
  }
  const unsaved=()=>sending||el('answer').value!==confirmed;
  // Written only when the state changes, so a screen reader does not repeat it on every keystroke.
  function mark() {
    const text=sending?'Wysyłamy tekst. Nie zamykaj strony.':
      confirmed===null?'Nie mamy potwierdzenia, że ten tekst jest zapisany. Skopiuj go, zanim odświeżysz lub zamkniesz stronę.':
      unsaved()?'Masz niezapisane zmiany. Przepadną, jeśli zamkniesz lub odświeżysz stronę bez zapisania.':
      'Brak niezapisanych zmian. Strona nie zapisuje sama: tekst, którego nie zapiszesz, przepadnie po jej zamknięciu.';
    if(el('unsaved').textContent!==text) el('unsaved').textContent=text;
  }
  function send(operation,fields) {sending=true;mark();return call(operation,fields);}
  // Submitting deletes the draft and the server does not compare versions then, so a tab with an older
  // text asks first. A change between this check and the submission is still possible.
  async function check() {
    const view=await send('inspect').catch(e=>{throw failure(e.message,'check');});
    if(view?.state==='submitted') throw failure('submitted','check');
    if(view?.state!=='in_progress'||!Number.isSafeInteger(view.draft?.version)) throw failure('invalid','check');
    if(view.draft.version!==version) throw failure('changed','check');
  }
  function show(view) {
    for(const id of ['start','work','receipt']) el(id).hidden=true;
    if(view.state==='submitted') {
      el('answer').value=confirmed='';el('receipt').hidden=false;el('message').textContent='Odpowiedź została przyjęta.';return;
    }
    if(view.state==='not_started') {
      el('start').hidden=false;el('message').textContent='Czas na wykonanie: '+view.durationMinutes+' min. Licznik ruszy po rozpoczęciu.';return;
    }
    if(view.state!=='in_progress') throw new Error('invalid');
    // The database has already checked expiry. A candidate's device clock is
    // untrusted; the timestamp below is display-only, never an access gate.
    deadline=Date.parse(view.deadlineAt); if(!Number.isFinite(deadline)) throw new Error('invalid');
    el('title').textContent=view.test.title;el('instructions').textContent=view.test.instructions;
    // Mirrors polishDateTime() in lib/polish-date-time.ts (SC-014f): Polish time, zone named, device zone ignored.
    el('output').textContent=view.test.expectedOutput;el('until').textContent=new Date(deadline).toLocaleString('pl-PL',{timeZone:'Europe/Warsaw',dateStyle:'long',timeStyle:'short'})+' (czasu polskiego)';
    // Read back: a textarea normalises line breaks.
    el('answer').value=view.draft.text;confirmed=el('answer').value;version=view.draft.version;el('work').hidden=false;
    el('message').textContent='Wpisz odpowiedź. Możesz zapisać szkic przed wysłaniem.';
  }
  // Only refusals the candidate can act on get their own text. Server reasons (shortlist, revoked, expired) are never named.
  function refusal(e) {
    const {operation:op,message:status}=e;
    if(op==='link') return 'Ten link jest niepełny. Otwórz go jeszcze raz z wiadomości albo skopiuj w całości.';
    if(op==='exchange'&&status==='404') return 'Ten link nie działa albo był już użyty. Jeśli otwierasz go ponownie w tej samej przeglądarce, odśwież stronę, aby wrócić do zadania. Jeśli to nie pomoże, napisz do osoby, która przysłała link.';
    if(linked&&(op==='bootstrap'||op==='exchange')) return 'Nie udało się teraz otworzyć zadania. Odczekaj minutę i otwórz link z wiadomości jeszcze raz.';
    if(op==='inspect'&&status==='403') return 'Aby otworzyć zadanie, użyj linku z wiadomości.';
    if((op==='inspect'||op==='start')&&status==='404') return 'Zadanie nie jest teraz dostępne. Napisz do osoby, która przysłała link.';
    if(op==='check') {
      if(status==='changed') return 'Nie wysłaliśmy tej odpowiedzi. W innej karcie lub oknie zapisano w międzyczasie inną wersję szkicu. Skopiuj swój tekst, odśwież stronę, porównaj go z zapisanym szkicem i wyślij właściwą wersję.';
      if(status==='submitted') return 'Nie wysłaliśmy tekstu z tej karty, bo odpowiedź na to zadanie została już wysłana wcześniej, na przykład z innej karty. Wysłanej odpowiedzi nie można zmienić. Jeśli chcesz zachować ten tekst, skopiuj go. W razie wątpliwości napisz do osoby, która przysłała link.';
      if(status==='404') return 'Nie wysłaliśmy tej odpowiedzi: zadanie nie jest teraz dostępne lub czas minął. Skopiuj ją i napisz do osoby, która przysłała link.';
      return 'Nie wysłaliśmy tej odpowiedzi, bo nie udało się sprawdzić stanu zadania. Skopiuj ją, odśwież stronę, wklej i wyślij jeszcze raz.';
    }
    if((op==='save'||op==='submit')&&status==='404') return 'Zadanie nie jest teraz dostępne i tej zmiany nie zapisano. Skopiuj swoją odpowiedź i napisz do osoby, która przysłała link.';
    return null;
  }
  // Closes an open confirmation. Nothing has been sent, and the message says so.
  function reconsider() {
    if(el('confirmation').hidden!==false)return;
    el('confirmation').hidden=true;el('message').textContent='Odpowiedź nie została wysłana. Możesz ją dalej zmieniać.';
  }
  async function run(action) {
    if(busy)return; busy=true; el('controls').disabled=true;el('confirmation').hidden=true;
    try {await action();}catch(e) {
      el('message').textContent=refusal(e)||(e.message==='409'?'Stan zadania zmienił się lub czas minął. Zachowaj swoją odpowiedź i odśwież stronę.':
        'Nie udało się potwierdzić operacji. Zachowaj treść i odśwież stronę, aby sprawdzić stan.');
      // Unknown mutation outcome: never retry automatically; keep a selectable copy of unsent text.
      const answer = el('answer').value;
      if (answer) { confirmed = null; el('recovery-text').value = answer; el('recovery').hidden = false; }
      return;
    }finally{busy=sending=false;mark();}
    el('controls').disabled=false;
  }
  document.addEventListener('DOMContentLoaded',()=>{
    el('answer').oninput=()=>{reconsider();mark();};
    // The browser shows its own question; returnValue is for browsers that ignore preventDefault here.
    globalThis.onbeforeunload=event=>{if(unsaved()){event.preventDefault();event.returnValue=true;}};
    el('begin').onclick=()=>run(async()=>show(await call('start',{requestKey:crypto.randomUUID()})));
    el('save').onclick=()=>run(async()=>{
      const draft=el('answer').value;
      const result=await send('save',{draft,expectedVersion:version,requestKey:crypto.randomUUID()});
      version=result.version;confirmed=draft;el('message').textContent='Szkic zapisany. Odpowiedź nie jest jeszcze wysłana.';
    });
    // In the page, not window.confirm: a mail app's browser may suppress dialogs and nobody could submit.
    el('submit').onclick=()=>{
      if(busy)return;
      if(!el('answer').value.trim()){el('message').textContent='Wpisz odpowiedź przed wysłaniem.';return;}
      el('confirmation').hidden=false;el('message').textContent='Odpowiedź nie jest jeszcze wysłana. Potwierdź wysłanie pod polem odpowiedzi.';
      // The section, not its button: a held or repeated Enter must not confirm.
      el('confirmation').focus();
    };
    el('cancel').onclick=()=>{reconsider();el('answer').focus();};
    el('confirm').onclick=()=>run(async()=>{
      const workSample=el('answer').value;
      await check();
      show(await send('submit',{answer:{workSample},requestKey:crypto.randomUUID()}));
    });
    run(async()=>{
      try {
        if(grant&&!/^grant=[0-9a-f]{64}$/.test(grant))throw failure('invalid','link');
        csrf=(await call('bootstrap')).csrf;
        if(grant) csrf=(await call('exchange',{token:grant.slice(6)})).csrf;
      } finally {grant='';}
      show(await call('inspect'));
    });
  });
})();</script></head><body><main><h1 id="title">Zadanie kompetencyjne</h1>
<p role="status" id="message">Sprawdzamy dostęp do zadania…</p>
<fieldset id="controls" disabled><legend>Twoja próba</legend><section hidden id="start"><button id="begin">Rozpocznij zadanie</button></section>
<section hidden id="work"><h2>Instrukcja</h2><p id="instructions"></p><h3>Oczekiwany rezultat</h3><p id="output"></p>
<p>Termin: <time id="until"></time></p><label>Twoja odpowiedź <textarea maxlength="20000" id="answer" rows="12"></textarea></label>
<p role="status" id="unsaved"></p>
<button id="save">Zapisz szkic</button><button id="submit">Wyślij odpowiedź ostateczną</button>
<section hidden id="confirmation" role="group" tabindex="-1" aria-labelledby="confirmation-title" aria-describedby="confirmation-text"><h3 id="confirmation-title">Wysłać odpowiedź?</h3>
<p id="confirmation-text">Po wysłaniu nie można już zmienić odpowiedzi ani wysłać jej drugi raz.</p>
<button id="confirm">Tak, wyślij</button> <button id="cancel">Wróć do odpowiedzi</button></section></section>
<p id="receipt" hidden>Możesz zamknąć tę stronę.</p></fieldset>
<section id="recovery" hidden><h2>Kopia odpowiedzi do skopiowania</h2>
<p>Skopiuj poniższy tekst przed odświeżeniem. Przeglądarka może zapytać, czy opuścić stronę: potwierdź dopiero po skopiowaniu. Nie wysyłaj go ponownie bez sprawdzenia stanu zadania.</p>
<label>Twoja zachowana odpowiedź<textarea id="recovery-text" readonly rows="12"></textarea></label></section>
<noscript>Ta strona wymaga JavaScript.</noscript></main></body></html>`;
}
