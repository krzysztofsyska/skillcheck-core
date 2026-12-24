import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { readFileSync } from 'node:fs';

function hrefs(html) {
  return [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
}

// Next puts a random build id and hashed asset names into the HTML; by chance they can contain digits such as
// "299". Only these generated names are removed before looking for withdrawn prices, all other content stays.
function withoutBuildNames(html, buildId = readFileSync('.next/BUILD_ID', 'utf8').trim()) {
  return html.replaceAll(buildId, '').replace(/\/_next\/static\/[\w./~-]+/g, '');
}

async function startServer(t, extraEnv = {}) {
  const reservation = createServer();
  await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve));
  const port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)], {
    env: {
      ...process.env,
      // General marketing contract with packages disabled. The separate SC-019
      // runtime suite proves ON requests actually hit the local catalog RPC.
      SC19_PACKAGES_ENABLED: 'false',
      // Announced packages (WERYFIKACJA, ASSESSMENT CENTER) are visible by default (ROADMAP R4); this suite
      // exercises the kill switch (exact value "false") unless a test overrides it.
      PUBLIC_FUTURE_OFFERS_ENABLED: 'false',
      NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:9',
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'test-only-public-key',
      NEXT_PUBLIC_SITE_URL: `http://127.0.0.1:${port}`,
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', (data) => { logs += data; });
  child.stderr.on('data', (data) => { logs += data; });
  t.after(() => child.kill());
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) throw new Error(logs);
    try { ready = (await fetch(base)).ok; } catch {}
    if (ready) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.ok(ready, 'Next server started');
  return { base, logs: () => logs };
}

test('withdrawn prices are searched in the page content, not in generated build names', () => {
  const generated = '<script src="/_next/static/chunks/0a299-x_1.js"></script><script>{"b":"cn299gV3"}</script>';
  assert.equal(withoutBuildNames(generated, 'cn299gV3').includes('299'), false);
  assert.ok(withoutBuildNames(`${generated}<p>299 zł</p><script>{"price":299}</script>`, 'cn299gV3').includes('<p>299 zł</p><script>{"price":299}'));
});

test('public offer and demo pages respond without an account', async (t) => {
  const server = await startServer(t);
  const { base } = server;
  const logsText = () => server.logs();

  const homeResponse = await fetch(`${base}/`, { redirect: 'manual' });
  assert.equal(homeResponse.status, 200);
  assert.match(homeResponse.headers.get('content-type'), /text\/html/);
  const home = await homeResponse.text();
  // Hormozi offer layout (owner decision 2026-11-02): the result-first headline leads,
  // the old brand line moves into "dlaczego samo CV nie wystarcza".
  assert.match(home, /<h1 id="hero-title">Masz kandydatów\. Sprawdź, komu warto poświęcić czas\.<\/h1>/);
  assert.match(home, /Podobne CV\. Różni ludzie\. Zupełnie inne wyniki w pracy\./);
  assert.match(home, /Dlaczego samo CV nie wystarcza/);
  const heroIndex = home.indexOf('Masz kandydatów. Sprawdź, komu warto poświęcić czas.');
  assert.ok(heroIndex > -1 && heroIndex < home.indexOf('Podobne CV. Różni ludzie.'), 'headline precedes the moved brand line');
  // Slogans kept from the approved copy.
  for (const slogan of [
    'Własne CV. Mniej pracy powtarzalnej.',
    'CV pokazuje deklaracje. Sprawdź więcej.',
    'Nie płać za większy zakres, niż potrzebujesz.',
    'Wiesz, skąd bierze się każda kwota.',
    'Najpierw sprawdź. Potem zdecyduj.',
  ]) assert.ok(home.includes(slogan), `slogan kept: ${slogan}`);
  // Required section order.
  const sectionOrder = ['id="korzysci"', 'id="jak-to-dziala"', 'id="przyklad"', 'id="kalkulator"', 'id="pakiety"', 'id="agencja"', 'id="zalozenia"', 'id="faq"', 'id="zgloszenie"'];
  let cursor = -1;
  for (const section of sectionOrder) {
    const at = home.indexOf(section);
    assert.ok(at > cursor, `section ${section} present and in order`);
    cursor = at;
  }
  assert.match(home, /300 zł brutto/);
  assert.equal(home.includes('Po wycenie'), false);
  assert.equal(home.includes('To koncepcja oferty do oceny'), false);
  assert.equal(home.includes('Cena robocza z wizualizacji'), false);
  // Only FREE and PRESELEKCJA can be bought today, but the later stages carry their
  // approved prices (owner decision 2026-11-02, reconfirmed in chat the same evening).
  assert.equal((home.match(/>Planowany pakiet<\/p>/g) ?? []).length, 0);
  // Owner decision 2026-11-10: while the payment operator was verifying the shop, WERYFIKACJA and ASSESSMENT CENTER are
  // hidden from the public pages (PUBLIC_FUTURE_OFFERS_ENABLED unset or not "true"). Their copy stays in the code.
  for (const hidden of ['id="planowane-pakiety"', 'id="przyklady-pakietow"', 'WERYFIKACJA', 'ASSESSMENT CENTER', 'Assessment Center', '615 zł', '1 499 zł', 'w przygotowaniu — nie można jeszcze kupić', 'Cena zatwierdzona', 'do 10 testowanych osób', 'do 6 finalistów', 'To plan rozwoju.', 'Zapytaj o plan']) {
    assert.equal(home.includes(hidden), false, `announced packages hidden on the home page: ${hidden}`);
  }
  assert.match(home, /Wypróbuj FREE — 0 zł/);
  assert.match(home, /Kup PRESELEKCJĘ/);
  // Withdrawn prices must not come back.
  for (const price of ['299', '369', '899', '1 799', '1799', '1845']) {
    assert.equal(withoutBuildNames(home).includes(price), false, `stale price ${price} removed from the home page`);
  }
  assert.ok(home.includes('5 analiz CV'), 'approved FREE scope (owner 2026-11-02)');
  assert.ok(home.includes('60 analiz CV'), 'approved PRESELEKCJA scope (owner 2026-10-28)');
  // Voicebot is not shown anywhere on the public offer (owner decision 2026-11-02).
  for (const voice of ['voicebot', 'Voicebot', 'rozmów AI', 'rozmowy AI', 'rozmowa weryfikacyjna', 'Rozmowa weryfikacyjna', 'rozmów z botem', 'rozmowy z botem']) {
    assert.equal(home.includes(voice), false, `no voicebot copy on the home page: ${voice}`);
  }
  assert.match(home, /KTIG CONSULTING/);
  const homeHrefs = hrefs(home);
  for (const href of ['/demo', '/register', '/login', '/dashboard', '/#korzysci', '/#jak-to-dziala', '/#przyklad', '/#pakiety', '/#faq']) {
    assert.ok(homeHrefs.includes(href), `home link ${href}`);
  }
  assert.equal(home.includes('<form'), false);
  assert.equal(home.includes('Zapłać'), false);
  assert.equal(home.includes('Aktywuj pakiet'), false);

  // SC-LEGAL-001: company data and legal documents required for payment operator shop verification.
  for (const text of ['NIP 7394002294', 'KRS 0001110252', 'REGON 528903093', '+48 730 266 909']) assert.ok(home.includes(text), `footer ${text}`);
  // Every legal document required for the payment operator shop verification is reachable
  // from the footer of every public page, not only from the registration form.
  for (const href of ['/regulamin', '/regulamin/umowa-powierzenia', '/regulamin/formularz-odstapienia',
    '/polityka-prywatnosci', '/ai', '/platnosci-i-reklamacje', '/kontakt']) assert.ok(homeHrefs.includes(href), `footer link ${href}`);
  assert.match(home, />Regulamin sklepu</, 'footer names the shop terms');
  for (const [path, heading, marker, docx] of [
    ['/regulamin', 'Regulamin świadczenia usług SkillCheck', 'Stripe Payments Europe, Limited', '/legal/01_Regulamin_SkillCheck_v1.0.docx'],
    ['/polityka-prywatnosci', 'Polityka prywatności SkillCheck', 'Wykazu podatników VAT', '/legal/02_Polityka_prywatnosci_v1.0.docx'],
    ['/regulamin/umowa-powierzenia', 'Umowa powierzenia przetwarzania danych osobowych (DPA)', 'art. 28 ust. 3 RODO', '/legal/03_Umowa_powierzenia_DPA_v1.0.docx'],
    ['/regulamin/formularz-odstapienia', 'Wzór formularza odstąpienia od umowy', 'informuję o moim odstąpieniu', '/legal/04_Formularz_odstapienia_v1.0.docx'],
    ['/ai', 'AI i nadzór człowieka w SkillCheck', 'Decyzję podejmuje człowiek', '/legal/05_AI_i_nadzor_czlowieka_v1.0.docx'],
  ]) {
    const response = await fetch(`${base}${path}`, { redirect: 'manual' });
    assert.equal(response.status, 200, path);
    const html = await response.text();
    assert.ok(html.includes(`<h1>${heading}</h1>`), `${path} heading`);
    assert.ok(html.includes(marker), `${path} content`);
    assert.ok(html.includes('NIP 7394002294'), `${path} footer`);
    assert.equal(html.includes('PROJEKT'), false, `${path} has no draft marker`);
    assert.equal(html.includes('NIE PUBLIKOWAĆ'), false, `${path} has no draft marker`);
    assert.ok(hrefs(html).includes(docx), `${path} docx link`);
    const file = await fetch(`${base}${docx}`);
    assert.equal(file.status, 200, docx);
  }
  assert.equal(home.includes('Kup teraz'), false);
  assert.equal(home.includes('127.0.0.1:9'), false);

  // SC-PAYMENTS-SUMMARY: contact and payments/complaints summary, public, data from shared sources.
  const { COMPANY } = await import('../lib/legal.ts');
  const { preselekcjaOffer } = await import('../lib/preselekcja-offer.ts');
  const contact = await fetch(`${base}/kontakt`, { redirect: 'manual' });
  assert.equal(contact.status, 200);
  const contactHtml = await contact.text();
  for (const value of [COMPANY.name, 'ul. Michała Kajki', COMPANY.krs, COMPANY.nip, COMPANY.regon, COMPANY.email, COMPANY.phone]) {
    assert.ok(contactHtml.includes(value), `/kontakt has ${value}`);
  }
  assert.ok(hrefs(contactHtml).includes('/rozmowa'));
  const summary = await fetch(`${base}/platnosci-i-reklamacje`, { redirect: 'manual' });
  assert.equal(summary.status, 200);
  const summaryHtml = await summary.text();
  assert.ok(summaryHtml.includes('<h1>Płatności, reklamacje i odstąpienie od umowy</h1>'));
  assert.ok(summaryHtml.includes(`${preselekcjaOffer.grossPln} zł brutto`), 'price from the shared offer');
  assert.ok(summaryHtml.includes(COMPANY.email));
  for (const href of ['/regulamin', '/regulamin/formularz-odstapienia', '/#pakiety', '/kontakt']) assert.ok(hrefs(summaryHtml).includes(href), `summary link ${href}`);
  for (const paragraph of ['§ 2, § 3 i § 6', '§ 7', '§ 8', '§ 10', '§ 2 i § 11', '§ 1']) assert.ok(summaryHtml.includes(`Regulamin, ${paragraph}<`), paragraph);
  // Figures and addressees taken from the Regulamin; a later edit must not change them silently.
  for (const fact of ['2 dni roboczych', 'w ciągu 14 dni od jej otrzymania', 'w ciągu 14 dni od zawarcia umowy', 'wyłącznie przedsiębiorcy na prawach konsumenta', 'niezgodności usługi cyfrowej z umową']) assert.ok(summaryHtml.includes(fact), fact);
  assert.doesNotMatch(summaryHtml, /voicebot|rozmow[ay] głosow|DRAFT/i);
  assert.doesNotMatch(summaryHtml, /WERYFIKACJA|ASSESSMENT CENTER/, 'announced packages hidden in the payments summary');
  // Same rule as the offer pages: Stripe only as a method being prepared.
  assert.match(summaryHtml, /Płatność online przez Stripe jest przygotowywana/);
  assert.doesNotMatch(summaryHtml, /Przelewy24|PayPro/);


  // Owner decision 2026-11-11: the voice annex is withdrawn. Neither the page nor its .docx is served.
  for (const gone of ['/regulamin/aneks-rozmowy-glosowe', '/legal/06_Aneks_1_Rozmowy_glosowe_v1.0.docx']) {
    const response = await fetch(`${base}${gone}`, { redirect: 'manual' });
    assert.equal(response.status, 404, `${gone} is not published`);
  }

  // Sales pilot intake is available without enabling paid checkout or AI.
  assert.ok(homeHrefs.includes('/kalkulator'), 'marketing links to clickable calculator');
  assert.match(home, /Sprawdź koszt rekrutacji/);
  assert.match(home, /Wypróbuj FREE — 0 zł/);
  assert.ok(homeHrefs.includes('/preselekcja'), 'marketing points to PRESELEKCJA pilot');
  // SC-BUY-001: one click from the home page to the package checkout screen.
  assert.ok(homeHrefs.includes('/kup/preselekcja'), 'home page has the Kup PRESELEKCJĘ button');
  assert.match(home, /Kup PRESELEKCJĘ/);
  // Every CTA leads to an existing path: FREE, the offer page or the calculator.
  for (const href of homeHrefs.filter((link) => link.startsWith('/') && !link.startsWith('/_next') && !link.startsWith('/legal/'))) {
    const target = href.split('#')[0] || '/';
    assert.ok(
      ['/', '/demo', '/kalkulator', '/preselekcja', '/kup/preselekcja', '/rozmowa', '/register', '/login', '/dashboard', '/regulamin',
        '/regulamin/umowa-powierzenia', '/regulamin/formularz-odstapienia', '/platnosci-i-reklamacje', '/kontakt',
        '/polityka-prywatnosci', '/ai', '/prywatnosc'].includes(target),
      `home CTA points at an existing path: ${href}`,
    );
  }

  const calculatorRoute = await fetch(`${base}/kalkulator`, { redirect: 'manual' });
  assert.equal(calculatorRoute.status, 307);
  assert.equal(new URL(calculatorRoute.headers.get('location'), base).pathname, '/kalkulator-demo.html');
  // Encoded spellings of the address must never return the unfiltered file (404 is fine, it fails closed).
  for (const variant of ['/kalkulator-demo%2Ehtml', '/kalkulator-demo%2ehtml', '/kalkulator-demo.htm%6C', '/kalkulator%2Ddemo.html', '/%6Balkulator-demo.html', '/content/kalkulator-demo.html']) {
    const response = await fetch(`${base}${variant}`);
    const body = await response.text();
    assert.equal(/WERYFIKACJA|ASSESSMENT CENTER|615 zł|future-offers:/.test(body), false, `no announced packages via ${variant}`);
  }
  const calculatorResponse = await fetch(`${base}/kalkulator-demo.html`);
  assert.equal(calculatorResponse.status, 200);
  assert.ok(calculatorResponse.headers.get('content-type')?.includes('text/html'));
  const calculator = await calculatorResponse.text();
  assert.match(calculator, /data-pack="pre"/);
  assert.match(calculator, /data-pack="free"/);
  assert.match(calculator, /data-package-price="pre">300 zł</);
  assert.match(calculator, /data-package-price="free">0 zł</);
  assert.match(calculator, /pre:30000/);
  assert.match(calculator, /PRE_PACKAGE_CV=60;/);
  assert.match(calculator, /id="volumeSlider"/);
  assert.match(calculator, /nie pobiera płatności/i);
  // The calculator shows the cost of manual CV reading and the agency comparison
  // on editable assumptions, with no AI cost and no margin (owner decision 2026-11-02).
  assert.match(calculator, /id="timePerCv"/);
  assert.match(calculator, /id="hourlyTimeCost"/);
  assert.match(calculator, /id="manualHours"/);
  assert.match(calculator, /id="manualCost"/);
  assert.match(calculator, /id="agencyFixed"/);
  assert.match(calculator, /id="extraCosts"/);
  assert.match(calculator, /nie jest gwarantowana oszczędność|nie gwarantowana oszczędność/);
  assert.match(calculator, /Wiesz, skąd bierze się każda kwota\./);
  assert.match(calculator, /Nie płać za większy zakres, niż potrzebujesz\./);
  assert.match(calculator, /Najpierw sprawdź\. Potem zdecyduj\./);
  assert.match(calculator, /Własne CV\. Mniej pracy powtarzalnej\./);
  assert.match(calculator, /CV pokazuje deklaracje\. Sprawdź więcej\./);
  // No demo purchase, no unapproved prices, no voicebot, no AI cost or margin.
  assert.equal(calculator.includes('Kup teraz'), false);
  assert.equal(calculator.includes('buyDemoButton'), false);
  assert.equal(calculator.includes('data-pack="verify"'), false);
  assert.equal(calculator.includes('data-pack="ac"'), false);
  // The calculator sells only PRESELEKCJA; the later stages are hidden with the rest of the announced offers.
  for (const hidden of ['615 zł', '1 499 zł', 'WERYFIKACJA', 'ASSESSMENT CENTER', 'kolejny etap', 'future-offers:']) {
    assert.equal(calculator.includes(hidden), false, `announced packages hidden in the calculator: ${hidden}`);
  }
  for (const price of ['299', '369', '899', '1799', '1 799', '1845']) {
    assert.equal(withoutBuildNames(calculator).includes(price), false, `stale price ${price} removed from the calculator`);
  }
  for (const voice of ['voicebot', 'Voicebot', 'rozmów AI', 'rozmowy AI', 'rozmów voicebota', 'Rozmowy voicebota', 'próbna rozmowa']) {
    assert.equal(calculator.includes(voice), false, `no voicebot copy in the calculator: ${voice}`);
  }
  for (const internal of ['marża', 'marży', 'koszt AI', 'koszty AI', 'narzut']) {
    assert.equal(calculator.toLowerCase().includes(internal.toLowerCase()), false, `no internal cost or margin shown: ${internal}`);
  }
  for (const href of ['/preselekcja', '/preselekcja#free']) {
    assert.ok(hrefs(calculator).includes(href), `calculator CTA to ${href}`);
  }
  // A pool bigger than one package must not be ordered through the single-package
  // proforma request: it goes to the enquiry path, which keeps the chosen pool.
  assert.match(calculator, /const orderTarget=\(\)=>/);
  assert.match(calculator, /prePackages\(state\.cv\)===1\s*\?\{href:'\/preselekcja'/);
  assert.match(calculator, /source:'calculator-v4',pack:'pre',cv:String\(state\.cv\)/);
  assert.match(calculator, /id="orderNote"/);
  // The downloadable summary must state the real number of packages and analyses,
  // not a single package, when the chosen pool needs more than one.
  assert.match(calculator, /Analizy CV objęte zamówieniem: '\+\(state\.pack==='free'\?String\(FREE_CV\):prePackages\(state\.cv\)\*PRE_PACKAGE_CV/);
  assert.match(calculator, /'Zakres: '\+prePackages\(state\.cv\)\+' × pakiet '\+PRE_PACKAGE_CV/);
  assert.doesNotMatch(calculator, /Zakres: pakiet 60 analiz CV/, 'summary no longer hardcodes one package');

  const orderResponse = await fetch(`${base}/preselekcja`, { redirect: 'manual' });
  assert.equal(orderResponse.status, 200);
  assert.match(orderResponse.headers.get('content-type'), /text\/html/);
  const order = await orderResponse.text();
  assert.match(order, /PRESELEKCJA — 60 analiz CV za 300 zł brutto/);
  const orderText = order.replaceAll('<!-- -->', '');
  for (const fact of [/243,90 zł netto/, /ważne przez 3 miesiące/, /faktury proforma/, /2 dni roboczych/, /fakturę VAT/]) assert.match(orderText, fact);
  // Payment on the offer page (owner decision 2026-11-02, narrowed after review):
  // only the method that actually works is offered. Stripe may be named as being
  // prepared, never as a way to pay now, because there is no live checkout behind it.
  assert.match(orderText, /faktury proforma/);
  assert.doesNotMatch(orderText, /Stripe[^.]{0,40}(albo|lub) przelew/, 'Stripe is never offered as a way to pay now');
  assert.doesNotMatch(orderText, /Przelewy24|PayPro/);
  if (orderText.includes('Stripe')) {
    assert.match(orderText, /przez Stripe jest przygotowywana/, 'Stripe only as a prepared method');
  }
  assert.ok(hrefs(order).includes('/regulamin') && hrefs(order).includes('/polityka-prywatnosci'));
  assert.doesNotMatch(order, /potwierdzane indywidualnie|pilotaż/);
  assert.match(order, /Cena|cenę|cena/);
  assert.match(order, /Nie przesyłaj CV zwykłym e-mailem/);
  assert.match(order, /samo utworzenie konta nie przyznaje analiz/);
  const inquiries = hrefs(order).filter(href => href.startsWith('mailto:pomoc@skillcheck.pl?subject='));
  assert.equal(inquiries.length, 2, 'paid inquiry and FREE inquiry are separate');
  for (const href of inquiries) {
    const url = new URL(href.replaceAll('&amp;', '&'));
    const subject = url.searchParams.get('subject');
    const body = url.searchParams.get('body');
    assert.ok(subject && !/zamówienie|zakup|zapłać/i.test(subject), 'email is not a placed order');
    assert.ok(body && body.includes('\r\n'), 'RFC6068 CRLF mail body');
    assert.doesNotMatch(body, /osoba kontaktowa|numer telefonu|imię i nazwisko/i);
    // Both enquiries ask for the company identifiers the operator needs to verify
    // the company, so no extra round of messages is required before activation.
    assert.match(body, /NIP:/);
    assert.doesNotMatch(body, /PESEL|@example/i);
  }
  assert.ok(homeHrefs.includes('/preselekcja#free'), 'FREE CTA anchors to the FREE section');
  assert.match(order, /id="free"/, 'FREE anchor is on section, below sticky header');
  assert.ok(hrefs(order).includes('/register'));
  // The offer remains public. Account navigation resolves the signed-in company
  // list or the existing login guard without guessing a company's private URL.
  assert.ok(hrefs(order).includes('/login'), 'offer page CTA for an existing account');
  // This server runs with SC19_PACKAGES_ENABLED=false, which is also what the
  // production runbook specifies for now. With packages off the company panel
  // hides the Pakiety entry and the checkout page only shows a "not available
  // yet" notice, so the public page must not promise an order there: the CTA is
  // registration, stated as registration.
  assert.doesNotMatch(orderText, /Zamów w panelu firmy/, 'no panel order is promised while packages are off');
  assert.match(orderText, /Załóż konto firmowe/);
  assert.match(orderText, /zamówienia w panelu firmy jeszcze nie składasz/);
  assert.match(orderText, /po zaksięgowaniu wpłaty z faktury proforma/);
  const offerPage = readFileSync(new URL('../app/preselekcja/page.tsx', import.meta.url), 'utf8');
  assert.match(offerPage, /catalogEnabled \? "Zamów w panelu firmy" : "Załóż konto firmowe"/,
    'the panel-order CTA appears only when SC19_PACKAGES_ENABLED is on');
  assert.match(offerPage, /Zakup może złożyć wyłącznie właściciel konta firmy/,
    'the owner-only rule is still stated on the flag-on path');
  assert.ok(hrefs(order).includes('/dashboard'), 'public offer links back to the account');
  assert.ok(hrefs(order).every(href => !href.startsWith('/dashboard/')), 'no tenant-specific URL on the public offer page');
  assert.doesNotMatch(order, /<form[ >]/);
  assert.doesNotMatch(order, /Zapłać|Kup teraz|Aktywuj pakiet/);
  assert.match(home, /PRESELEKCJA: 60 CV za 300 zł/);
  assert.match(home, /Według oferty/);
  assert.match(home, /Analiza 60 CV, shortlista i raport/, 'approved PRESELEKCJA description');
  assert.match(home, /Analiza 5 CV/, 'approved FREE description');
  assert.match(order, /zawsze weryfikuje osoba prowadząca rekrutację/);
  // SC-BUY-001: the offer page carries the same one-click purchase button.
  assert.ok(hrefs(order).includes('/kup/preselekcja'), 'offer page has the Kup PRESELEKCJĘ button');
  assert.match(order, /Kup PRESELEKCJĘ/);
  assert.doesNotMatch(order, /<li>Wyniki, ranking, shortlistę i raport weryfikuje/);
  const comparison = readFileSync(new URL('../app/components/marketing/package-comparison.tsx', import.meta.url), 'utf8');
  const lines = comparison.split('\n');
  const offer = lines.find(line => line.includes('name:"PRESELEKCJA"'));
  assert.ok(offer, 'PRESELEKCJA offer defined');
  assert.match(offer, /scope:`\$\{preselectionCount \?\? sc19PolicyPendingScope\}/);
  assert.match(comparison, /preselekcjaAnalyses\(catalogEnabled, sizes\)/);
  const offerModule = readFileSync(new URL('../app/components/marketing/preselekcja-offer.ts', import.meta.url), 'utf8');
  assert.match(offerModule, /if \(sizes\) return sizes\.PRESELEKCJA;\s*return catalogEnabled \? null : preselekcjaOffer\.analyses;/, 'live catalog wins; enabled failure shows no number');
  // The approved figures live in lib/ so the checkout client component reads the
  // same numbers as the marketing pages; the calculator is checked against them.
  const offerSource = readFileSync(new URL('../lib/preselekcja-offer.ts', import.meta.url), 'utf8');
  assert.match(offerModule, /export \{ preselekcjaOffer, freeOffer \} from "\.\.\/\.\.\/\.\.\/lib\/preselekcja-offer";/, 'one source of the approved figures');
  // The static calculator cannot read the catalog: keep its package size and net price equal to the approved offer.
  assert.equal(calculator.match(/PRE_PACKAGE_CV=(\d+);/)?.[1], offerSource.match(/analyses: (\d+),/)?.[1]);
  assert.equal(calculator.match(/PRE_NET_CENTS=(\d+);/)?.[1], offerSource.match(/netPln: "(\d+),(\d+)"/)?.slice(1).join(''));
  assert.equal(calculator.match(/FREE_CV=(\d+);/)?.[1], offerSource.match(/freeOffer = \{\s*analyses: (\d+),/)?.[1], 'calculator FREE size equals the approved offer');
  assert.equal(
    calculator.match(/BASE_GROSS_CENTS=\{free:0,pre:(\d+)\}/)?.[1],
    String(Number(offerSource.match(/grossPln: (\d+),/)?.[1]) * 100),
    'calculator gross price equals the approved offer',
  );
  assert.doesNotMatch(comparison, /WERYFIKACJA[^\n]*price:/, 'no price for the later stages');
  assert.doesNotMatch(comparison, /ASSESSMENT CENTER[^\n]*price:/, 'no price for the later stages');
  assert.doesNotMatch(offer, /60 analiz CV|Shortlista 5–10 kandydatów/);
  const cvRow = lines.find(line => line.trimStart().startsWith('["Analizy CV"'));
  const shortlistRow = lines.find(line => line.trimStart().startsWith('["Shortlista \/ raport preselekcji"'));
  assert.ok(cvRow?.includes('analyses === null ? sc19PolicyPendingCell : String(analyses)'));
  assert.ok(shortlistRow?.includes('"Według oferty"'));

  const demoResponse = await fetch(`${base}/demo`, { redirect: 'manual' });
  assert.equal(demoResponse.status, 200);
  assert.match(demoResponse.headers.get('content-type'), /text\/html/);
  const demo = await demoResponse.text();
  assert.match(demo, /Dane demonstracyjne — fikcyjny przykład prezentacji informacji o kandydatach/);
  assert.match(demo, /nie jest wynikiem analizy wykonanej dla użytkownika/);
  const demoHrefs = hrefs(demo);
  assert.ok(demoHrefs.includes('/'), 'demo link back to the offer');
  assert.ok(demoHrefs.includes('/register'), 'demo link to register');
  for (const label of ['Przedstawiciel handlowy', 'Piotr Adamski', 'Helena Nowak', 'Marta Zielińska', 'Doświadczenie w sprzedaży B2B', 'Pozyskiwanie klientów', 'Praca z CRM', 'Prowadzenie negocjacji', 'Brak danych', 'Do wyjaśnienia']) {
    assert.match(demo, new RegExp(label));
  }
  assert.doesNotMatch(demo, /\d+\s*%/);
  assert.equal(demo.includes('<form'), false);
  assert.equal(demo.includes('Zapłać'), false);
  assert.equal(demo.includes('Aktywuj pakiet'), false);
  assert.equal(demo.includes('127.0.0.1:9'), false);
  assert.equal(logsText().includes('127.0.0.1:9'), false);
});

test('announced packages are visible by default and hidden only by PUBLIC_FUTURE_OFFERS_ENABLED="false"', async (t) => {
  const { isPublicFutureOffersEnabled, renderCalculatorHtml } = await import('../lib/public-future-offers.ts');
  assert.equal(isPublicFutureOffersEnabled({}), true, 'unset means on (ROADMAP R4)');
  for (const value of ['', 'true', 'TRUE', '1', 'yes']) assert.equal(isPublicFutureOffersEnabled({ PUBLIC_FUTURE_OFFERS_ENABLED: value }), true, `"${value}" means on`);
  assert.equal(isPublicFutureOffersEnabled({ PUBLIC_FUTURE_OFFERS_ENABLED: 'false' }), false, 'exact "false" is the kill switch');

  const source = readFileSync(new URL('../content/kalkulator-demo.html', import.meta.url), 'utf8');
  const off = renderCalculatorHtml(source, false);
  const on = renderCalculatorHtml(source, true);
  assert.equal(off.includes('WERYFIKACJA'), false);
  assert.equal(off.includes('future-offers:'), false);
  assert.ok(on.includes('615 zł brutto za 60 CV') && on.includes('ASSESSMENT CENTER — kolejny etap'));
  assert.equal(on.includes('future-offers:'), false, 'markers never reach the browser');
  // Only the marked blocks differ; the PRESELEKCJA calculator is the same either way.
  assert.ok(off.includes('data-pack="pre"') && on.includes('data-pack="pre"'));
  assert.ok(source.includes('615 zł brutto za 60 CV'), 'the copy stays in the source file');
  assert.throws(() => renderCalculatorHtml('<p>a</p><!--future-offers:start--><p>WERYFIKACJA</p>', false), /unpaired/, 'unpaired marker fails closed');
  // The copy also stays in the offer data module.
  const offers = readFileSync(new URL('../app/components/marketing/future-offers.ts', import.meta.url), 'utf8');
  assert.ok(offers.includes('WERYFIKACJA') && offers.includes('ASSESSMENT CENTER'));

  // Empty value = variable effectively unset: the default must show the packages.
  const { base } = await startServer(t, { PUBLIC_FUTURE_OFFERS_ENABLED: '' });
  const home = await (await fetch(`${base}/`)).text();
  assert.match(home, /id="planowane-pakiety"/);
  assert.match(home, /615 zł brutto/);
  assert.match(home, /1 499 zł brutto/);
  assert.match(home, /Cena zatwierdzona · w przygotowaniu — nie można jeszcze kupić/);
  assert.match(home, /60 CV · do 10 testowanych osób/);
  assert.match(home, /50 CV · do 6 finalistów/);
  assert.match(home, /Wypróbuj FREE — 0 zł/);
  assert.match(home, /300 zł/);
  assert.match(home, /do 10 testowanych osób/);
  assert.match(home, /do 6 finalistów/);
  assert.match(home, /Rozszerzenie do 7–10 osób wymaga osobnej oferty/);
  const futureStart = home.indexOf('id="planowane-pakiety"');
  const futureEnd = home.indexOf('To plan rozwoju.', futureStart);
  assert.ok(futureStart > -1 && futureEnd > futureStart);
  const future = home.slice(futureStart, futureEnd);
  assert.ok(hrefs(future).length === 2 && hrefs(future).every(href => href === '/rozmowa'), 'future offers link only to contact, never checkout');
  assert.match(future, /Nie można ich jeszcze kupić/);
  const previewStart = home.indexOf('id="przyklady-pakietow"');
  assert.ok(previewStart > futureStart && previewStart < futureEnd, 'demo is inside planned offers');
  assert.equal(/<form[\s>]|<input[\s>]|<textarea[\s>]/.test(future), false, 'announced offers collect nothing');
  const calculator = await (await fetch(`${base}/kalkulator-demo.html`)).text();
  assert.match(calculator, /615 zł brutto za 60 CV/);
  assert.match(calculator, /1 499 zł brutto za 50 CV/);
  assert.match(calculator, /WERYFIKACJA — kolejny etap/);
  assert.equal(calculator.includes('future-offers:'), false);
  const summary = await (await fetch(`${base}/platnosci-i-reklamacje`)).text();
  assert.match(summary, /WERYFIKACJA i ASSESSMENT CENTER mają charakter informacyjny/);
  // No bot / voice / phone-call copy in any shown block, and no buy path for the announced packages.
  const botWords = /voicebot|bot\b|botem|bota\b|rozmow[ayę] (?:AI|telefoniczn|z bot)|rozmów (?:AI|telefoniczn|z bot)|połączeni[ae] telefoniczn/i;
  for (const [name, text] of [['future block', future], ['calculator', calculator]]) {
    assert.equal(botWords.test(text.replace(/<[^>]+>/g, ' ')), false, `no bot copy in ${name}`);
  }
  assert.equal(/checkout|zamow|kup[- ]?weryfik|buy/i.test(hrefs(future).join(' ')), false, 'no buy link in announced packages');
  assert.equal(/Kup WERYFIKACJ|Kup ASSESSMENT|Kup Assessment/.test(home + calculator), false, 'announced packages have no buy button');
  assert.equal(/data-pack="(?:verify|ac)"/.test(calculator), false, 'calculator offers no announced-package purchase');
});

test('SC-016f: on production the comparison stops saying "cannot buy yet" only with live sales of the packages on', async (t) => {
  const blockOf = home => home.slice(home.indexOf('id="planowane-pakiety"'));
  const off = blockOf(await (await fetch(`${(await startServer(t, { PUBLIC_FUTURE_OFFERS_ENABLED: '', VERCEL_ENV: 'production', SC19_LIVE_EXTENDED_PACKAGES_ENABLED: '' })).base}/`)).text());
  assert.match(off, /Cena zatwierdzona · w przygotowaniu — nie można jeszcze kupić/);
  assert.match(off, /Nie można ich jeszcze kupić/);
  assert.match(off, /Co musi powstać przed uruchomieniem\?/);
  // The flag alone on Preview does not change the public copy (live sales exist only on production).
  const preview = blockOf(await (await fetch(`${(await startServer(t, { PUBLIC_FUTURE_OFFERS_ENABLED: '', VERCEL_ENV: 'preview', SC19_LIVE_EXTENDED_PACKAGES_ENABLED: 'true' })).base}/`)).text());
  assert.match(preview, /nie można jeszcze kupić/);
  const on = blockOf(await (await fetch(`${(await startServer(t, { PUBLIC_FUTURE_OFFERS_ENABLED: '', VERCEL_ENV: 'production', SC19_LIVE_EXTENDED_PACKAGES_ENABLED: 'true' })).base}/`)).text());
  assert.match(on, /Cena zatwierdzona · do kupienia w panelu firmy/);
  assert.match(on, /możesz kupić po zalogowaniu, w panelu firmy/);
  assert.doesNotMatch(on, /nie można jeszcze kupić|Nie można ich jeszcze kupić|Co musi powstać przed uruchomieniem|Termin uruchomienia nie został ustalony/i);
  assert.match(on, /615 zł brutto/); assert.match(on, /1 499 zł brutto/);
  // Still no buy button or checkout link on the public page: the purchase happens in the company panel.
  assert.equal(/Kup WERYFIKACJ|Kup ASSESSMENT|Kup Assessment|\/billing\/checkout/.test(on), false);
});

test('SC-016g: calculator, payments page, home intro and previews follow the live-sales flag (production only)', async (t) => {
  const { renderCalculatorHtml } = await import('../lib/public-future-offers.ts');
  const source = readFileSync(new URL('../content/kalkulator-demo.html', import.meta.url), 'utf8');
  const strip = html => html.replace(/<[^>]+>/g, ' ');
  const botWords = /voicebot|\bbot\b|botem|bota\b|rozmow[ayę] (?:AI|telefoniczn|z bot)|rozmów (?:AI|telefoniczn|z bot)|połączeni[ae] telefoniczn/i;

  // Pure renderer: default (flag off) keeps today's copy, no markers leak, on swaps only the marked copy.
  const off = renderCalculatorHtml(source, true);
  const offExplicit = renderCalculatorHtml(source, true, false);
  assert.equal(offExplicit, off);
  assert.match(off, /Dziś kupisz FREE albo PRESELEKCJĘ/);
  assert.equal((off.match(/pakietu nie można dziś kupić/g) || []).length, 2);
  assert.match(off, /Żadnego z nich nie można dziś kupić ani aktywować/);
  assert.equal(/po zalogowaniu/.test(off), false);
  const on = renderCalculatorHtml(source, true, true);
  assert.equal(/nie można dziś kupić|ani aktywować|Dziś kupisz|Bez terminu uruchomienia/.test(on), false);
  assert.equal((on.match(/kupisz po zalogowaniu, w panelu firmy/g) || []).length >= 3, true);
  assert.ok(on.includes('615 zł brutto za 60 CV') && on.includes('1 499 zł brutto za 50 CV'));
  for (const html of [off, on]) assert.equal(/future-offers:|extended-(?:on|off):/.test(html), false, 'markers never reach the browser');
  assert.equal(botWords.test(strip(on)), false, 'no bot copy with live sales on');
  assert.equal(/data-pack="(?:verify|ac)"|Kup WERYFIKACJ|Kup ASSESSMENT/.test(on), false, 'no new buy button');
  // Kill switch wins over the live flag: nothing about the announced packages is shown.
  const hidden = renderCalculatorHtml(source, false, true);
  assert.equal(/WERYFIKACJA|ASSESSMENT CENTER|po zalogowaniu/.test(hidden), false);
  assert.match(hidden, /Dziś kupisz FREE albo PRESELEKCJĘ/);
  assert.equal(renderCalculatorHtml(source, false, false), renderCalculatorHtml(source, false, true));
  assert.throws(() => renderCalculatorHtml('<!--extended-off:start--><p>x</p>', true, true), /unpaired/);

  // HTTP: off (default), Preview with the flag on, and production with the flag on.
  const fetchText = async (env, path) => (await fetch(`${(await startServer(t, { PUBLIC_FUTURE_OFFERS_ENABLED: '', ...env })).base}${path}`)).text();
  const offEnvs = [
    { VERCEL_ENV: 'production', SC19_LIVE_EXTENDED_PACKAGES_ENABLED: '' },
    { VERCEL_ENV: 'preview', SC19_LIVE_EXTENDED_PACKAGES_ENABLED: 'true' },
    { VERCEL_ENV: 'production', SC19_LIVE_EXTENDED_PACKAGES_ENABLED: 'false' },
  ];
  for (const env of offEnvs) {
    const pay = await fetchText(env, '/platnosci-i-reklamacje');
    assert.match(pay, /WERYFIKACJA i ASSESSMENT CENTER mają charakter informacyjny/);
    const calc = await fetchText(env, '/kalkulator-demo.html');
    assert.equal(calc, off, `calculator unchanged for ${JSON.stringify(env)}`);
    const home = await fetchText(env, '/');
    assert.match(home, /Dziś kupisz FREE i PRESELEKCJĘ\./);
    assert.match(home, /Planowany pełny test: 8 zamkniętych i 4 otwarte\./);
    assert.match(home, /Raport ma połączyć deklaracje z CV/);
    assert.match(home, /SkillCheck ma przygotować propozycję testu/);
    assert.match(home, /Oba pakiety są w przygotowaniu\./);
  }
  const liveEnv = { VERCEL_ENV: 'production', SC19_LIVE_EXTENDED_PACKAGES_ENABLED: 'true' };
  const pay = await fetchText(liveEnv, '/platnosci-i-reklamacje');
  assert.doesNotMatch(pay, /charakter informacyjny/);
  assert.match(pay, /WERYFIKACJA i ASSESSMENT CENTER kupisz po zalogowaniu, w panelu firmy/);
  assert.equal(botWords.test(strip(pay)), false);
  const calc = await fetchText(liveEnv, '/kalkulator-demo.html');
  assert.equal(calc, on);
  const home = await fetchText(liveEnv, '/');
  assert.match(home, /Kupisz FREE, PRESELEKCJĘ, a po zalogowaniu także WERYFIKACJĘ i ASSESSMENT CENTER/);
  assert.doesNotMatch(home, /Dziś kupisz FREE i PRESELEKCJĘ|Planowany pełny test|Raport ma połączyć|SkillCheck ma przygotować|Oba pakiety są w przygotowaniu|planowanych pakietach|ma zaczynać/);
  assert.match(home, /Raport łączy deklaracje z CV/);
  assert.match(home, /SkillCheck przygotowuje propozycję testu/);
  assert.match(home, /Oba pakiety kupisz po zalogowaniu, w panelu firmy\./);
  assert.match(home, /615 zł brutto/); assert.match(home, /1 499 zł brutto/);
  assert.equal(botWords.test(strip(home.slice(home.indexOf('id="pakiety"'), home.indexOf('id="agencja"')))), false, 'no bot copy in the packages section');
  assert.equal(/Kup WERYFIKACJ|Kup ASSESSMENT|Kup Assessment|\/billing\/checkout/.test(home), false);
  // Kill switch wins: the live flag does not bring the packages back.
  const killHome = await fetchText({ ...liveEnv, PUBLIC_FUTURE_OFFERS_ENABLED: 'false' }, '/');
  assert.match(killHome, /Dziś kupisz FREE i PRESELEKCJĘ\./);
  assert.equal(/planowane-pakiety|po zalogowaniu także WERYFIKACJĘ/.test(killHome), false);
  const killPay = await fetchText({ ...liveEnv, PUBLIC_FUTURE_OFFERS_ENABLED: 'false' }, '/platnosci-i-reklamacje');
  assert.equal(/WERYFIKACJA i ASSESSMENT CENTER/.test(killPay), false);
});

test('SC-016g: CV pool slider copy follows the live-sales flag (source)', () => {
  const slider = readFileSync(new URL('../app/components/pricing/cv-pool-slider.tsx', import.meta.url), 'utf8');
  const page = readFileSync(new URL('../app/cennik/suwak-cv/page.tsx', import.meta.url), 'utf8');
  const route = readFileSync(new URL('../app/kalkulator/demo-html/route.ts', import.meta.url), 'utf8');
  assert.match(slider, /extendedOnSale = false/, 'default keeps today\'s copy');
  assert.match(slider, /"Nie można jeszcze kupić\. Cena orientacyjna\."/, 'old copy kept verbatim');
  assert.match(slider, /extendedOnSale && pkg\.code !== "PRESELEKCJA"/);
  assert.match(page, /extendedOnSale=\{livePaidPackagesOnSale\(\)\}/, 'one rule, reused from paid-package-screens');
  assert.match(route, /livePaidPackagesOnSale\(\)/);
  assert.equal(/voicebot|\bbot\b/i.test(slider), false);
  // Rule reuse: no second definition of the flag condition in the files touched by SC-016g.
  for (const f of ['app/platnosci-i-reklamacje/page.tsx', 'app/components/marketing/home-page.tsx', 'app/cennik/suwak-cv/page.tsx', 'app/kalkulator/demo-html/route.ts', 'lib/public-future-offers.ts']) {
    assert.equal(/SC19_LIVE_EXTENDED_PACKAGES_ENABLED/.test(readFileSync(new URL('../' + f, import.meta.url), 'utf8').replace(/\/\/.*$/gm, '')), false, `${f} reads the flag only through livePaidPackagesOnSale`);
  }
  const offers = readFileSync(new URL('../app/components/marketing/future-offers.ts', import.meta.url), 'utf8');
  assert.equal(/voicebot|\bbot\b/i.test(offers), false);
});

test('copy of announced packages has no bot copy and exact prices (source)', () => {
  const offers = readFileSync(new URL('../app/components/marketing/future-offers.ts', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../content/kalkulator-demo.html', import.meta.url), 'utf8');
  const block = [...html.matchAll(/<!--future-offers:start-->([\s\S]*?)<!--future-offers:end-->/g)].map(m => m[1]).join(' ');
  assert.ok(block.length > 0);
  for (const [name, text] of [['future-offers.ts', offers], ['calculator blocks', block]]) {
    assert.equal(/voicebot|bot\b|botem|rozmow[ayę] (?:AI|telefoniczn|z bot)|rozmów (?:AI|telefoniczn|z bot)/i.test(text), false, `no bot copy in ${name}`);
  }
  assert.match(offers, /price: "615 zł brutto"/);
  assert.match(offers, /price: "1 499 zł brutto"/);
  assert.ok(block.includes('615 zł brutto za 60 CV') && block.includes('1 499 zł brutto za 50 CV'));
  assert.ok(/nie można dziś kupić/.test(block));
});
