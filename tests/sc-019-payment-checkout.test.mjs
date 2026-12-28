import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

// Exercise the shipped component and its event handlers with deterministic
// browser I/O. This is a component-contract test, not a browser/processor E2E.
// Resolve the component's own relative imports from its real directory, so the
// shipped shared net/VAT module is exercised rather than a test double.
const require = createRequire(new URL('../app/dashboard/[companyId]/billing/checkout/checkout.tsx', import.meta.url));
const source = await readFile(new URL('../app/dashboard/[companyId]/billing/checkout/checkout.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: {
  jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
} }).outputText;
const companyId = '00000000-0000-4000-8000-000000000001';
// One whole PRESELEKCJA package (60 CV): the default pool on the slider is one package,
// so the amount and the CV count posted and shown are the offer's own.
const offer = (id = 'offer-a') => ({ id, revision: 'revision-v1', amountMinor: 12345,
  currency: 'PLN', credits: 60, termsRevision: 'terms-v1', termsText: 'Synthetic terms',
  validUntilMs: 4102444800000 });
// R7: the request key carries the number of whole packages bought (here 1).
const requestKey = o => `sc19:request:${companyId}:${o.id}:${o.termsRevision}:1`;
const orderKey = `sc19:order:${companyId}`;
const ok = data => ({ ok: true, json: async () => structuredClone(data) });

async function harness({ offers = [offer()], entries = [], checkout, order, clientNow, storageUnavailable=false,
  checkoutAvailable = true, offersResponse, search = '', statusOnly = false, testMode = false,
  recruitmentId, currentCompany = companyId, cvPoolEnabled } = {}) {
  const storage = new Map(entries), posts = [], redirects = [], statusReads = [], replacedUrls = [];
  const hooks = [], effects = [];
  let cursor = 0, sequence = 0, offerReads = 0, tree;
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in hooks)) hooks[index] = { value: typeof initial === 'function' ? initial() : initial };
      return [hooks[index].value, next => {
        hooks[index].value = typeof next === 'function' ? next(hooks[index].value) : next;
      }];
    },
    useEffect(callback, deps) {
      const index = cursor++;
      if (!(index in hooks) || deps.some((value, i) => !Object.is(value, hooks[index].deps[i]))) {
        hooks[index]?.cleanup?.();
        hooks[index] = { deps };
        effects.push(() => { hooks[index].cleanup = callback(); });
      }
    },
  };
  const context = {
    exports: {}, Intl, URL, URLSearchParams, Date:clientNow===undefined?Date:class extends Date {static now(){return clientNow;}}, AbortController,
    // Node resolves a TypeScript source only with its extension; Next adds it.
    require(name) { return name === 'react' ? react : require(name.startsWith('.') ? name + '.ts' : name); },
    crypto: { randomUUID() { return `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`; } },
    sessionStorage: {
      getItem: key => {if(storageUnavailable)throw Error('blocked');return storage.get(key) ?? null;},
      setItem: (key, value) => {if(storageUnavailable)throw Error('blocked');storage.set(key, value);},
      removeItem: key => {if(storageUnavailable)throw Error('blocked');storage.delete(key);},
    },
    window: { location: { search, href: `https://app.fixture.invalid/dashboard/${companyId}/billing/checkout${search}`,
      assign: url => redirects.push(url) },
      history: { state: null, replaceState: (_state, _title, url) => replacedUrls.push(String(url)) } },
    async fetch(url, options) {
      if (url.startsWith('/api/billing/offers?')) {
        offerReads++;
        if (offersResponse) return offersResponse(offerReads);
        return ok({ checkoutAvailable, offers:typeof offers==='function'?offers(offerReads):offers });
      }
      if (url === '/api/billing/checkout') {
        const input = JSON.parse(options.body);
        posts.push(input);
        return checkout(input, posts.length);
      }
      if (url.startsWith('/api/billing/orders/')) {
        statusReads.push(url);
        return order(url,options);
      }
      throw Error(`Unexpected request: ${url}`);
    },
  };
  runInNewContext(compiled, context);
  function render() {
    cursor = 0;
    tree = context.exports.default({ companyId: currentCompany, recruitmentId, statusOnly, testMode,
      ...(cvPoolEnabled === undefined ? {} : { cvPoolEnabled }) });
    for (const effect of effects.splice(0)) effect();
    return tree;
  }
  function elements(node, result = []) {
    if (Array.isArray(node)) { for (const item of node) elements(item, result); return result; }
    if (!node || typeof node !== 'object') return result;
    result.push(node);
    elements(node.props?.children, result);
    return result;
  }
  function find(type, text) {
    render();
    return elements(tree).find(node => node.type === type &&
      (text === undefined || String(node.props.children).includes(text)));
  }
  async function click(label) {
    const button = find('button', label);
    assert.ok(button, `Missing button: ${label}`);
    assert.notEqual(button.props.disabled, true, `Disabled button: ${label}`);
    await button.props.onClick();
    render();
  }
  render();
  // Flush the catalog fetch and its chained callbacks; no real timer/network I/O.
  await new Promise(resolve => setImmediate(resolve));
  render();
  // The terms checkbox, not the CV pool number input rendered above it.
  function checkbox() {
    render();
    return elements(tree).find(node => node.type === 'input' && node.props.type === 'checkbox');
  }
  function setPool(value) {
    render();
    const input = elements(tree).find(node => node.type === 'input' && node.props.type === 'number');
    assert.ok(input, 'Missing CV pool input');
    input.props.onChange({ target: { value: String(value) } });
    render();
  }
  return { storage, posts, redirects, statusReads, replacedUrls, find, click, checkbox, setPool,
    uuidCount: () => sequence,
    accept() { checkbox().props.onChange({ target: { checked: true } }); render(); },
    close() { for (const hook of hooks) hook?.cleanup?.(); },
  };
}

test('uncertain checkout responses reuse the persisted request and cannot start a fresh purchase', async t => {
  const selected = offer();
  const h = await harness({ checkout: async () => { throw Error('Lost HTTP response'); } });
  t.after(h.close);
  h.accept();
  await h.click('Zamawiam');
  await h.click('Zamawiam');
  assert.equal(h.posts.length, 2);
  assert.equal(h.posts[0].requestId, h.posts[1].requestId);
  assert.equal(h.storage.get(requestKey(selected)), h.posts[0].requestId);
  assert.equal(h.uuidCount(), 1);
  assert.equal(h.find('button', 'Kup kolejny'), undefined);
  assert.deepEqual(h.redirects, []);
});

test('server-confirmed payment permits an explicit new purchase with fresh request and renewed terms', async t => {
  const selected = offer();
  const oldRequest = '00000000-0000-4000-8000-000000000099';
  const h = await harness({ entries: [[requestKey(selected), oldRequest], [orderKey, 'paid-order']],
    checkout: async (_input, count) => count === 1
      ? ok({ orderId: 'paid-order', status: 'paid' })
      : ok({ orderId: 'new-order', status: 'awaiting_payment', checkoutUrl: 'https://pay.fixture.invalid/new' }),
    order: async () => ok({ status: 'paid', credits: 60, offerId: selected.id, termsRevision: selected.termsRevision }),
  });
  t.after(h.close);
  h.accept();
  await h.click('Zamawiam');
  assert.equal(h.posts[0].requestId, oldRequest);
  assert.equal(h.statusReads.length, 1);
  assert.equal(h.find('button', 'Zamawiam').props.disabled, true);
  assert.deepEqual(h.redirects, []);
  await h.click('Kup kolejny');
  assert.equal(h.storage.has(requestKey(selected)), false);
  assert.equal(h.storage.has(orderKey), false);
  assert.equal(h.replacedUrls.length, 1, 'the return parameter is cleared from the address');
  assert.equal(h.checkbox().props.checked, false);
  assert.equal(h.find('button', 'Zamawiam').props.disabled, true);
  h.accept();
  await h.click('Zamawiam');
  assert.notEqual(h.posts[1].requestId, oldRequest);
  assert.equal(h.storage.get(requestKey(selected)), h.posts[1].requestId);
  assert.equal(h.storage.get(orderKey), 'new-order');
  assert.deepEqual(h.redirects, ['https://pay.fixture.invalid/new']);
});

test('reset of paid offer B preserves pending offer A and reuses its original request', async t => {
  const pending = offer('offer-a'), paid = offer('offer-b');
  const pendingRequest = '00000000-0000-4000-8000-000000000098';
  const h = await harness({ offers: [pending, paid], entries: [
    [requestKey(pending), pendingRequest], [requestKey(paid), 'paid-request'], [orderKey, 'paid-order-b'],
  ],
    checkout: async () => ok({ orderId: 'pending-order-a', status: 'awaiting_payment', checkoutUrl: 'https://pay.fixture.invalid/pending-a' }),
    order: async () => ok({ status: 'paid', credits: 60, offerId: paid.id, termsRevision: paid.termsRevision }),
  });
  t.after(h.close);
  assert.equal(h.find('select').props.value, pending.id);
  await h.click('Sprawdź status');
  await h.click('Kup kolejny');
  assert.equal(h.storage.has(requestKey(paid)), false);
  assert.equal(h.storage.get(requestKey(pending)), pendingRequest);
  h.accept();
  await h.click('Zamawiam');
  assert.equal(h.posts[0].offerId, pending.id);
  assert.equal(h.posts[0].requestId, pendingRequest);
  assert.equal(h.uuidCount(), 0);
  assert.deepEqual(h.redirects, ['https://pay.fixture.invalid/pending-a']);
});

for(const clientNow of [0,Date.now()+365*86400000])test(`server-approved offer remains purchasable with client clock ${clientNow===0?'behind':'ahead'}`,async t=>{
 const active={...offer(),validUntilMs:Date.now()+60000};
 const h=await harness({offers:[active],clientNow,checkout:async()=>ok({orderId:'active-order',status:'awaiting_payment',checkoutUrl:'https://pay.fixture.invalid/active'})});
 t.after(h.close);h.accept();await h.click('Zamawiam');
 assert.equal(h.posts.length,1);assert.deepEqual(h.redirects,['https://pay.fixture.invalid/active']);
});

test('server expiry refreshes terms, resets acceptance and never automatically submits a replacement purchase',async t=>{
 const initial=offer(),replacement={...offer('offer-new'),termsRevision:'terms-v2',amountMinor:23456};
 const h=await harness({clientNow:0,offers:read=>read===1?[initial]:[replacement],checkout:async()=>({ok:false,json:async()=>({error:'SC19_PAYMENT_OFFER_UNAVAILABLE'})})});
 t.after(h.close);h.accept();await h.click('Zamawiam');
 assert.equal(h.posts.length,1);assert.deepEqual(h.redirects,[]);
 assert.equal(h.find('select').props.value,replacement.id);
 assert.equal(h.checkbox().props.checked,false);assert.equal(h.find('button','Zamawiam').props.disabled,true);
 assert.ok(h.find('p','Oferta wygasła'));
 h.accept();await h.click('Zamawiam');assert.equal(h.posts[1].termsRevision,'terms-v2');
});

test('expired catalog becomes unavailable and a manual refresh requires fresh acceptance',async t=>{
 const h=await harness({offers:read=>read===2?[]:[offer()],checkout:async()=>({ok:false,json:async()=>({error:'SC19_PAYMENT_OFFER_UNAVAILABLE'})})});
 t.after(h.close);h.accept();await h.click('Zamawiam');
 assert.equal(h.find('button','Zamawiam'),undefined);
 await h.click('Odśwież oferty');assert.equal(h.checkbox().props.checked,false);
 assert.equal(h.find('button','Zamawiam').props.disabled,true);assert.equal(h.posts.length,1);
});

test('blocked sessionStorage still permits server-guarded checkout and keeps an in-memory retry hint',async t=>{
 const h=await harness({storageUnavailable:true,checkout:async(_input,n)=>{
  if(n===1)throw Error('lost');return ok({orderId:'recovered',status:'awaiting_payment',checkoutUrl:'https://pay.fixture.invalid/recovered'});
 }});
 t.after(h.close);h.accept();await h.click('Zamawiam');await h.click('Zamawiam');
 assert.equal(h.posts[0].requestId,h.posts[1].requestId);
 assert.deepEqual(h.redirects,['https://pay.fixture.invalid/recovered']);
});

test('conflicting unresolved purchase is explained without redirect or automatic retry',async t=>{
 const h=await harness({checkout:async()=>({ok:false,json:async()=>({error:'SC19_PAYMENT_PURCHASE_PENDING'})})});
 t.after(h.close);h.accept();await h.click('Zamawiam');
 assert.equal(h.posts.length,1);assert.deepEqual(h.redirects,[]);assert.ok(h.find('p','nierozliczone zamówienie'));
});

test('offers load without a provider: full summary with net/VAT/gross and a disabled pay button',async t=>{
 const h=await harness({checkoutAvailable:false,checkout:async()=>{throw Error('must not POST while checkout is unavailable');}});
 t.after(h.close);
 const amounts=h.find('table');
 assert.ok(amounts,'the order summary is rendered');
 const rows=JSON.stringify(amounts);
 // 12345 gross = 10037 net + 2308 VAT at 23%; gross is never recomputed.
 for(const expected of ['Pakiet','PRESELEKCJA','Liczba analiz CV','100,37','23,08','123,45'])
  assert.ok(rows.includes(expected),`summary is missing ${expected}`);
 assert.ok(h.find('details'),'the terms text is rendered');
 assert.ok(h.checkbox(),'the terms-acceptance checkbox is rendered');
 const button=h.find('button','Zamawiam');
 assert.ok(button,'the pay button is rendered');
 assert.equal(button.props.disabled,true,'the pay button is disabled while payment is being activated');
 h.accept();
 assert.equal(h.find('button','Zamawiam').props.disabled,true,'accepting the terms does not enable it');
 await h.find('button','Zamawiam').props.onClick();
 assert.equal(h.posts.length,0,'no checkout is ever posted while payment is unavailable');
 assert.deepEqual(h.redirects,[]);
 assert.ok(h.find('p','w trakcie uruchamiania'),'a clear Polish explanation is shown');
});

test('a missing checkoutAvailable flag is treated as unavailable and never as a working payment',async t=>{
 const h=await harness({offersResponse:()=>ok({offers:[offer()]}),checkout:async()=>{throw Error('must not POST');}});
 t.after(h.close);h.accept();
 assert.equal(h.find('button','Zamawiam').props.disabled,true);
 assert.equal(h.posts.length,0);
});

test('a server that answers SC19_PAYMENTS_DISABLED closes the button without losing the summary',async t=>{
 const h=await harness({checkout:async()=>({ok:false,json:async()=>({error:'SC19_PAYMENTS_DISABLED'})})});
 t.after(h.close);h.accept();
 assert.equal(h.find('button','Zamawiam').props.disabled,false,'the flag said checkout was available');
 await h.click('Zamawiam');
 assert.equal(h.posts.length,1);
 assert.deepEqual(h.redirects,[]);
 assert.equal(h.find('button','Zamawiam').props.disabled,true);
 assert.ok(h.find('table'),'the price and summary stay visible');
 assert.ok(h.find('p','w trakcie uruchamiania'));
});

// The offer READ itself can be refused: no provider and no catalog, which is what
// /api/billing/offers answers while SC19_PACKAGES_ENABLED is off. That is not a
// transport failure, so the page must say payments are being switched on rather
// than invite a pointless retry, and must never show a priced order form.
test('an offer read refused with SC19_PAYMENTS_DISABLED is explained, not reported as a load failure',async t=>{
 const h=await harness({offersResponse:()=>({ok:false,status:503,json:async()=>({error:'SC19_PAYMENTS_DISABLED'})}),
  checkout:async()=>{throw Error('must not POST');}});
 t.after(h.close);
 assert.ok(h.find('p','w trakcie uruchamiania'),'the switching-on explanation is shown');
 assert.equal(h.find('p','Nie udało się wczytać oferty'),undefined,'not presented as a failed load');
 assert.equal(h.find('table'),undefined,'no priced order summary without an offer');
 assert.equal(h.find('button','Zamawiam'),undefined);
 assert.equal(h.posts.length,0);
});

test('a company still awaiting verification is told so, not asked to retry',async t=>{
 // A brand-new company has no approval row, so the offer read is refused with
 // 403. Refreshing can never fix that, and the copy must not suggest it can.
 const h=await harness({offersResponse:()=>({ok:false,status:403,json:async()=>({error:'SC19_PAYMENT_FORBIDDEN'})}),
  checkout:async()=>{throw Error('must not POST');}});
 t.after(h.close);
 assert.ok(h.find('p','czeka na weryfikację'),'the real next step is named');
 assert.ok(h.find('p','pomoc@skillcheck.pl'),'a way to ask for it is given');
 assert.equal(h.find('p','Nie udało się wczytać oferty'),undefined,'not presented as a failed load');
 assert.equal(h.find('button','Zamawiam'),undefined);
 assert.equal(h.posts.length,0);
});

test('an offer read that fails for any other reason still asks the visitor to retry',async t=>{
 const h=await harness({offersResponse:()=>({ok:false,status:503,json:async()=>({error:'SC19_PAYMENT_RETRY'})}),
  checkout:async()=>{throw Error('must not POST');}});
 t.after(h.close);
 assert.ok(h.find('p','Nie udało się wczytać oferty'));
 assert.equal(h.find('button','Zamawiam'),undefined);
});

test('an available checkout still renders the breakdown and keeps working',async t=>{
 const h=await harness({checkout:async()=>ok({orderId:'order-a',status:'awaiting_payment',checkoutUrl:'https://pay.fixture.invalid/a'})});
 t.after(h.close);
 assert.ok(JSON.stringify(h.find('table')).includes('123,45'));
 assert.ok(!h.find('p','w trakcie uruchamiania'));
 h.accept();await h.click('Zamawiam');
 assert.deepEqual(h.redirects,['https://pay.fixture.invalid/a']);
});

// R7: the amount is gross per package times the package count, so net and VAT are
// derived from that gross with the shared formula (the server pair is per package).
test('net and VAT of the chosen package count are derived from the gross amount',async t=>{
 const served={...offer(),amountMinor:30000,netMinor:24390,vatMinor:5610,vatBasisPoints:2300};
 const h=await harness({offers:[served],checkoutAvailable:false});
 t.after(h.close);
 const rows=JSON.stringify(h.find('table'));
 for(const expected of ['243,90','56,10','300,00'])assert.ok(rows.includes(expected),`missing ${expected}`);
});

test('return from Stripe requests the authenticated order status and cannot claim success from the URL', async t => {
  const id = '00000000-0000-4000-8000-000000000003';
  let method;
  const h = await harness({ search:`?stripe=${id}&success=true`, order:async (url,options) => {
    assert.ok(url.includes(id)); method=options?.method ?? 'GET'; return ok({status:'awaiting_payment'});
  } });
  t.after(h.close);
  assert.equal(method,'GET','a status read never changes the order');
  assert.equal(h.statusReads.length,1);
  assert.equal(h.find('button','Kup kolejny'),undefined);
});

test('flag-off Stripe return reads the pending order without loading offers or selling a new package', async t => {
  const id = '00000000-0000-4000-8000-000000000003';
  const h = await harness({ statusOnly:true, search:`?stripe=${id}`,
    offersResponse:()=>assert.fail('status-only must not load offers'), order:async()=>ok({status:'paid',credits:60}) });
  t.after(h.close);
  assert.equal(h.statusReads.length,1);
  assert.equal(h.find('button','Zamawiam'),undefined);
  assert.equal(h.find('button','Kup kolejny'),undefined);
  assert.ok(h.find('button','Sprawdź status'));
  assert.ok(h.find('p','Przyznano 60 analiz CV'));
});

const recruitment = 'bbbbbbbb-1111-4222-8333-444444444444';
const returnOrder = 'aaaaaaaa-1111-4222-8333-444444444444';
const returnKey = (company = companyId, id = returnOrder) => `sc19:recruitment:${company}:${id}`;

test('checkout remembers a recruitment per order and restores navigation after the external return', async t => {
  const departing = await harness({ recruitmentId: recruitment.toUpperCase(), checkout: async () =>
    ok({orderId:returnOrder,status:'awaiting_payment',checkoutUrl:'https://pay.fixture.invalid/order'}) });
  t.after(departing.close);
  departing.accept(); await departing.click('Zamawiam');
  assert.equal(departing.storage.get(returnKey()), recruitment);
  assert.deepEqual(departing.redirects, ['https://pay.fixture.invalid/order']);
  assert.deepEqual(Object.keys(departing.posts[0]).sort(), ['companyId','offerId','packageCode','packages','requestId','termsRevision']);
  assert.equal(departing.posts[0].packages, 1);
  assert.equal(departing.posts[0].packageCode, 'PRESELEKCJA');
  const returned = await harness({ search:`?stripe=${returnOrder}`, entries:[...departing.storage],
    order:async()=>ok({status:'awaiting_payment'}) });
  t.after(returned.close);
  assert.equal(returned.find('a','Wróć do rekrutacji').props.href, `/dashboard/${companyId}/recruitments/${recruitment}`);
  assert.equal(returned.statusReads.length, 1);
  assert.ok(returned.find('p','Czekamy na potwierdzenie'));
  assert.ok(returned.find('p','Powrót ze strony operatora nie jest potwierdzeniem'));
  assert.equal(returned.find('button','Kup kolejny'), undefined);
});

test('return navigation works with packages off without loading offers', async t => {
  const h = await harness({ statusOnly:true,search:`?stripe=${returnOrder}`,
    entries:[[returnKey(),recruitment]],offersResponse:()=>assert.fail('no offers'),
    order:async()=>ok({status:'awaiting_payment'}) });
  t.after(h.close);
  assert.equal(h.find('a','Wróć do rekrutacji').props.href, `/dashboard/${companyId}/recruitments/${recruitment}`);
  assert.equal(h.find('button','Zamawiam'),undefined);
});

test('return navigation never crosses company or order scopes', async t => {
  for (const entries of [
    [[returnKey('cccccccc-1111-4222-8333-444444444444'),recruitment]],
    [[returnKey(companyId,'dddddddd-1111-4222-8333-444444444444'),recruitment]],
  ]) {
    const h=await harness({search:`?stripe=${returnOrder}`,entries,order:async()=>ok({status:'awaiting_payment'})});
    t.after(h.close); assert.equal(h.find('a','Wróć do rekrutacji'),undefined);
  }
});

test('missing, malformed or inaccessible return hints fall back without affecting order status', async t => {
  for(const saved of [null,'','https://evil.example','//evil.example','../operator',recruitment+'/../operator',JSON.stringify([recruitment])]) {
    const h=await harness({search:`?stripe=${returnOrder}`,entries:saved===null?[]:[[returnKey(),saved]],
      order:async()=>ok({status:'awaiting_payment'})});
    t.after(h.close); assert.equal(h.find('a','Wróć do rekrutacji'),undefined); assert.equal(h.statusReads.length,1);
  }
  const h=await harness({search:`?stripe=${returnOrder}`,storageUnavailable:true,
    order:async()=>ok({status:'awaiting_payment'})});
  t.after(h.close); assert.equal(h.find('a','Wróć do rekrutacji'),undefined); assert.equal(h.statusReads.length,1);
});

test('blocked storage or invalid recruitment hints cannot prevent a checkout redirect', async t => {
  for(const options of [{recruitmentId:recruitment,storageUnavailable:true},{recruitmentId:'https://evil.example'},
    {recruitmentId:[recruitment]},{recruitmentId:undefined}]) {
    const h=await harness({...options,checkout:async()=>ok({orderId:returnOrder,status:'awaiting_payment',checkoutUrl:'https://pay.fixture.invalid/order'})});
    t.after(h.close);h.accept();await h.click('Zamawiam');
    assert.deepEqual(h.redirects,['https://pay.fixture.invalid/order']);
    assert.equal(h.storage.has(returnKey()),false);
  }
});

test('stored context alone never creates a return link without a Stripe order return', async t => {
  // A legacy `?p24=` return parameter is ignored: Stripe is the only provider (R7).
  for(const options of [{search:`?p24=${returnOrder}`},{search:''},{search:'?stripe=invalid'}]) {
    const h=await harness({...options,entries:[[returnKey(),recruitment]]});
    t.after(h.close);assert.equal(h.find('a','Wróć do rekrutacji'),undefined);assert.equal(h.statusReads.length,0);
  }
});

// R7: Stripe is the only payment provider (owner decision 19.11.2026). The
// paragraph under the accepted terms names Stripe, says the package is granted after
// Stripe confirms the payment and points to the complaint and withdrawal paragraphs.
// No Przelewy24-as-operator copy (PayPro, sandbox notice, P24_* codes) is left.
test('the payment paragraph under the terms names Stripe and the grant after confirmation', async t => {
  const h = await harness({ checkoutAvailable: false, checkout: async () => { throw Error('must not POST'); } });
  t.after(h.close);
  const paragraph = h.find('p', 'Płatność online obsługuje Stripe');
  assert.ok(paragraph, 'the payment paragraph is rendered under the terms');
  const text = String(paragraph.props.children);
  assert.ok(text.includes('Pakiet przyznajemy automatycznie po potwierdzeniu płatności przez Stripe'));
  assert.ok(text.includes('Zasady reklamacji i odstąpienia opisuje Regulamin (§ 10–11)'));
  assert.ok(!source.includes('Analizy przyznajemy po potwierdzeniu płatności przez operatora'),
    'the operator-only delivery claim is gone from the checkout source');
  for (const removed of ['PayPro', 'Sandboxie Przelewy24', 'P24_', 'Sprawdzamy potwierdzenie w Przelewy24', "'p24'"])
    assert.ok(!source.includes(removed), `dead Przelewy24 branch left in the checkout source: ${removed}`);
});

// Stripe test mode: nothing is charged, but the package IS granted on this account,
// so the screen says both halves plainly, and only in test mode.
test('the Stripe test-mode notice says nothing is charged AND the package is still granted', async t => {
  const test = await harness({ testMode:true });
  t.after(test.close);
  const note = test.find('p','Płatność testowa Stripe');
  assert.ok(note,'the test-mode notice is shown');
  const text = String(note.props.children);
  assert.match(text,/żadne pieniądze nie zostaną pobrane/);
  assert.match(text,/zostaną jednak przyznane na tym koncie/);
  const live = await harness({ testMode:false });
  t.after(live.close);
  assert.equal(live.find('p','Płatność testowa'),undefined,'not shown outside test mode');
});

// A buyer who abandons an unpaid payment can be left with an order whose provider
// session can no longer be opened; `checkout()` then answers
// SC19_PAYMENT_RECONCILIATION_REQUIRED and the one-unresolved-order rule blocks the
// next purchase. Retrying cannot clear it, so the screen must not invite a retry.
test('an order that can no longer be reconciled is named as such, not offered a retry', async t => {
  const h = await harness({ checkout: async () => ({ ok:false,
    json: async () => ({ error:'SC19_PAYMENT_RECONCILIATION_REQUIRED' }) }) });
  t.after(h.close);
  h.accept();
  await h.click('Zamawiam');
  const message = String(h.find('p','pomoc@skillcheck.pl').props.children);
  assert.match(message,/Ponawianie nie pomoże/);
  assert.equal(h.redirects.length,0);
});

// Any other failure names only its short machine code. A `detail` field in the
// response is never rendered, whatever it holds (R7: no provider-specific codes).
test('an unnamed checkout failure shows only its code and invites a retry; detail is never rendered', async t => {
  const failing = detail => harness({ checkout: async () => ({ ok:false, status:503,
    json: async () => ({ error:'SC19_PAYMENT_RETRY', ...(detail === undefined ? {} : { detail }) }) }) });
  for (const detail of [undefined, 'P24_UNAUTHORIZED', 'P24_SESSION_EXISTS', '<b>x</b>', 42]) {
    const h = await failing(detail);
    t.after(h.close);
    h.accept();
    await h.click('Zamawiam');
    const message = String(h.find('p','pomoc@skillcheck.pl').props.children);
    assert.match(message, /Ponów próbę/, String(detail));
    assert.match(message, /kod: SC19_PAYMENT_RETRY\.$/, String(detail));
    assert.equal(h.redirects.length, 0);
  }
  const html = await harness({ checkout: async () => ({ ok:false, status:502, json: async () => { throw Error('HTML'); } }) });
  t.after(html.close);
  html.accept();
  await html.click('Zamawiam');
  assert.match(String(html.find('p','pomoc@skillcheck.pl').props.children), /kod: HTTP 502\.$/);
});

// R5 W2b: the CV pool chosen in the form goes with the order only behind
// PRICING_CV_SLIDER_ENABLED (passed by page.tsx as `cvPoolEnabled`).
const redirecting = async () => ok({ orderId:'order-a', status:'awaiting_payment', checkoutUrl:'https://pay.fixture.invalid/a' });
test('R5 W2b: with the slider flag off the order request keeps its exact pre-W2b shape', async t => {
  for (const cvPoolEnabled of [undefined, false]) {
    const h = await harness({ checkout: redirecting, cvPoolEnabled });
    t.after(h.close);
    h.setPool(65);
    h.accept();
    await h.click('Zamawiam');
    assert.deepEqual(Object.keys(h.posts[0]).sort(),
      ['companyId','offerId','packageCode','packages','requestId','termsRevision']);
    assert.equal(h.posts[0].packages, 2);
    assert.equal('cvCount' in h.posts[0], false);
  }
});

test('R5 W2b: with the slider flag on the chosen CV pool is sent with the matching package count', async t => {
  for (const [pool, packages] of [[60, 1], [65, 2], [120, 2], [1200, 20]]) {
    const h = await harness({ checkout: redirecting, cvPoolEnabled: true });
    t.after(h.close);
    if (pool !== 60) h.setPool(pool);
    h.accept();
    await h.click('Zamawiam');
    assert.equal(h.posts.length, 1, String(pool));
    assert.equal(h.posts[0].cvCount, pool);
    assert.equal(h.posts[0].packages, packages);
    assert.equal(h.posts[0].packageCode, 'PRESELEKCJA');
    // Never a price or credits from the browser.
    assert.equal('amountMinor' in h.posts[0], false);
    assert.equal('credits' in h.posts[0], false);
    assert.deepEqual(h.redirects, ['https://pay.fixture.invalid/a']);
  }
});

test('R5 W2b: a pool the slider cannot produce is never posted, flag on or off', async t => {
  for (const cvPoolEnabled of [true, false]) for (const pool of [62, 0, 1205, 'abc']) {
    const h = await harness({ checkout: redirecting, cvPoolEnabled });
    t.after(h.close);
    h.setPool(pool);
    h.accept();
    assert.equal(h.find('button', 'Zamawiam').props.disabled, true, `${cvPoolEnabled} ${pool}`);
    assert.equal(h.posts.length, 0);
  }
});

test('R7: WERYFIKACJA sends a CV pool only with the slider flag on; a pool above the base shows the engine price', async t => {
  const weryfikacja = { ...offer('offer-w'), packageCode: 'WERYFIKACJA', amountMinor: 61500, credits: 60 };
  // Flag off: no pool input, the one-package request keeps its exact shape.
  for (const cvPoolEnabled of [undefined, false]) {
    const h = await harness({ offers: [weryfikacja], checkout: redirecting, cvPoolEnabled });
    t.after(h.close);
    assert.equal(h.find('small'), undefined, 'no pool input without the flag');
    assert.ok(h.find('h2', '615,00'));
    h.accept();
    await h.click('Zamawiam');
    assert.deepEqual(Object.keys(h.posts[0]).sort(), ['companyId','offerId','packageCode','packages','requestId','termsRevision']);
    assert.equal(h.posts[0].packages, 1);
    assert.ok(h.storage.has(`sc19:request:${companyId}:offer-w:terms-v1:1`));
  }
  // Flag on, base pool: the base package with cvCount 60.
  {
    const h = await harness({ offers: [weryfikacja], checkout: redirecting, cvPoolEnabled: true });
    t.after(h.close);
    assert.ok(h.find('h2', '615,00'));
    h.accept();
    await h.click('Zamawiam');
    assert.equal(h.posts[0].packageCode, 'WERYFIKACJA');
    assert.equal(h.posts[0].packages, 1);
    assert.equal(h.posts[0].cvCount, 60);
  }
  // Flag on, 100 CV: 622,87 zł brutto (net 506,40 zł), cvCount 100, never a price from the browser.
  {
    const h = await harness({ offers: [weryfikacja], checkout: redirecting, cvPoolEnabled: true });
    t.after(h.close);
    h.setPool(100);
    assert.ok(h.find('h2', '622,87'));
    assert.ok(h.find('small', 'dodatkowe CV: 0,16'));
    const table = JSON.stringify(h.find('table').props.children);
    assert.match(table, /506,40/);
    h.accept();
    await h.click('Zamawiam');
    assert.equal(h.posts[0].cvCount, 100);
    assert.equal(h.posts[0].packages, 1);
    assert.equal('amountMinor' in h.posts[0], false);
    assert.equal('credits' in h.posts[0], false);
    assert.ok(h.storage.has(`sc19:request:${companyId}:offer-w:terms-v1:1:cv100`));
  }
  // A pool below the base, off the co-5 ladder or above the maximum is never posted.
  for (const pool of [55, 62, 155]) {
    const h = await harness({ offers: [weryfikacja], checkout: redirecting, cvPoolEnabled: true });
    t.after(h.close);
    h.setPool(pool);
    h.accept();
    assert.equal(h.find('button', 'Zamawiam').props.disabled, true, String(pool));
    assert.equal(h.posts.length, 0);
  }
});

test('R5 W2b: a refused CV count shows the server sentence as text, resets acceptance and never redirects', async t => {
  const refusing = message => harness({ cvPoolEnabled: true, checkout: async () => ({ ok:false, status:400,
    json: async () => ({ error:'SC19_PAYMENT_CV_COUNT_INVALID', ...(message === undefined ? {} : { message }) }) }) });
  const sentence = 'Liczbę CV wybiera się co 5. 62 nie jest dozwoloną wartością.';
  const h = await refusing(sentence);
  t.after(h.close);
  h.accept();
  await h.click('Zamawiam');
  assert.ok(h.find('p', sentence));
  assert.equal(h.checkbox().props.checked, false);
  assert.deepEqual(h.redirects, []);
  for (const odd of [undefined, 42, '', 'x'.repeat(301)]) {
    const f = await refusing(odd);
    t.after(f.close);
    f.accept();
    await f.click('Zamawiam');
    assert.ok(f.find('p', 'Wybierz pulę CV ponownie'), String(odd));
  }
});

test('R5 W2b: page.tsx passes the slider flag from the server environment only', async () => {
  const page = await readFile(new URL('../app/dashboard/[companyId]/billing/checkout/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /cvPoolEnabled=\{process\.env\.PRICING_CV_SLIDER_ENABLED==='true'\}/);
  assert.doesNotMatch(source, /NEXT_PUBLIC_PRICING_CV_SLIDER/);
});

// SC-019v: back from Stripe through the cancel link, and an order whose session expired.
const cancelSearch = `?stripe=${returnOrder}&cancelled=1`;
const orderRead = (status, extra = {}) => ok({ status, credits: 60, offerId: 'offer-a', termsRevision: 'terms-v1',
  packageCode: 'PRESELEKCJA', ...extra });
const statusText = h => String(h.find('p', 'Płatność nie została dokończona')?.props.children ?? '');

test('SC-019v: a cancelled unpaid order says so and the next click resumes it with its own request id', async t => {
  const oldRequest = '00000000-0000-4000-8000-000000000097';
  const h = await harness({ search: cancelSearch, entries: [[requestKey(offer()), oldRequest]],
    order: async () => orderRead('awaiting_payment'), checkout: async () =>
      ok({ orderId: returnOrder, status: 'awaiting_payment', checkoutUrl: 'https://pay.fixture.invalid/same' }) });
  t.after(h.close);
  assert.match(statusText(h), /tego samego zamówienia, wybierz ten sam pakiet \(PRESELEKCJA, 60 analiz CV\)/);
  assert.match(statusText(h), /nie płać ponownie/);
  assert.equal(h.find('p', 'Czekamy na potwierdzenie'), undefined);
  h.accept();
  await h.click('Zamawiam');
  assert.equal(h.posts[0].requestId, oldRequest);
  assert.deepEqual(h.redirects, ['https://pay.fixture.invalid/same']);
});

test('SC-019v: the server status wins over the cancelled address, at once and on a later check', async t => {
  const paid = await harness({ search: cancelSearch, order: async () => orderRead('paid') });
  t.after(paid.close);
  assert.ok(paid.find('p', 'Płatność potwierdzona'));
  assert.equal(statusText(paid), '');
  let status = 'awaiting_payment';
  const later = await harness({ search: cancelSearch, order: async () => orderRead(status) });
  t.after(later.close);
  assert.notEqual(statusText(later), '');
  status = 'paid';
  await later.click('Sprawdź status');
  assert.ok(later.find('p', 'Płatność potwierdzona'));
  assert.equal(statusText(later), '');
  assert.ok(later.find('button', 'Kup kolejny'));
});

test('SC-019v: only cancelled=1 of the returned order changes the text; a status-only screen names no missing button', async t => {
  for (const search of [`?stripe=${returnOrder}`, `?stripe=${returnOrder}&cancelled=0`]) {
    const h = await harness({ search, order: async () => orderRead('awaiting_payment') });
    t.after(h.close);
    assert.ok(h.find('p', 'Czekamy na potwierdzenie'), search);
    assert.equal(statusText(h), '');
  }
  const h = await harness({ statusOnly: true, search: cancelSearch, order: async () => orderRead('awaiting_payment') });
  t.after(h.close);
  assert.match(statusText(h), /napisz na pomoc@skillcheck\.pl/);
  assert.doesNotMatch(statusText(h), /Zamawiam/);
});

test('SC-019v: after an expired order is read, the first click is a new purchase', async t => {
  const oldRequest = '00000000-0000-4000-8000-000000000096';
  const weryfikacja = { ...offer('offer-w'), packageCode: 'WERYFIKACJA', amountMinor: 61500 };
  for (const [search, options, key, extra, pool] of [
    [cancelSearch, {}, requestKey(offer()), {}],
    [`?stripe=${returnOrder}`, {}, `sc19:request:${companyId}:offer-a:terms-v1:2`, { credits: 120 }, 120],
    [cancelSearch, { offers: [weryfikacja], cvPoolEnabled: true }, `sc19:request:${companyId}:offer-w:terms-v1:1:cv100`,
      { offerId: 'offer-w', packageCode: 'WERYFIKACJA', credits: 100 }, 100],
  ]) for (const mark of [[], [[`${key}:order`, returnOrder]]]) {
    const h = await harness({ ...options, search, entries: [[key, oldRequest], ...mark],
      order: async () => orderRead('expired', extra), checkout: redirecting });
    t.after(h.close);
    assert.ok(h.find('p', 'Sesja płatności wygasła'));
    if (pool) h.setPool(pool);
    h.accept();
    await h.click('Zamawiam');
    assert.equal(h.posts.length, 1);
    assert.notEqual(h.posts[0].requestId, oldRequest);
    assert.equal(h.storage.get(key), h.posts[0].requestId);
    assert.deepEqual(h.redirects, ['https://pay.fixture.invalid/a']);
  }
});

test('SC-019v: going back to an expired order keeps the request id of a newer purchase', async t => {
  const buying = await harness({ checkout: redirecting });
  t.after(buying.close);
  buying.accept();
  await buying.click('Zamawiam');
  const newer = buying.posts[0].requestId;
  const h = await harness({ search: cancelSearch, entries: [...buying.storage],
    order: async () => orderRead('expired'), checkout: redirecting });
  t.after(h.close);
  h.accept();
  await h.click('Zamawiam');
  assert.equal(h.posts[0].requestId, newer);
  assert.equal(h.uuidCount(), 0);
});

test('SC-019v: a failed status read claims nothing and keeps the request id', async t => {
  const oldRequest = '00000000-0000-4000-8000-000000000095';
  const h = await harness({ search: cancelSearch, entries: [[requestKey(offer()), oldRequest]],
    order: async () => ({ ok: false, status: 503, json: async () => ({ error: 'SC19_PAYMENT_RETRY' }) }), checkout: redirecting });
  t.after(h.close);
  assert.ok(h.find('p', 'Nie udało się sprawdzić statusu'));
  assert.equal(statusText(h), '');
  h.accept();
  await h.click('Zamawiam');
  assert.equal(h.posts[0].requestId, oldRequest);
});
