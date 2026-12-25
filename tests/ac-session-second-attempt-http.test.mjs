import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { uuid } from './helpers/screening-report-fixture.mjs';
import { ids, sessionPayload } from './helpers/ac-session-payload.mjs';
import { hrbpCaseTemplate } from '../lib/assessment-center-session-template.ts';

// ROADMAP R3 / #276 (SC-AC-SESSION): the WRITE path of the second attempt over HTTP.
// The real Next server renders the session page; the test submits its real native forms
// (hidden server-action fields + textarea, as a browser without JavaScript does) and checks
// first work -> feedback -> revised work -> proof of change -> expert note, the unchanged
// first version, who sees which form, and the refusals for non-assessors, a viewer and a
// closed session. The Auth + PostgREST boundary is a synthetic stateful stub: it does NOT
// test RLS or the SQL rules (tests/ac-session-database.test.mjs and
// tests/sc016a-ac-end-to-end-database.test.mjs do). Synthetic data only, no real sends.
const [companyA] = [uuid(1)];
const posA = uuid(31), appA = ids.applicationA;
const viewer = uuid(61), strangerRecruiter = uuid(62);
const ts = '2026-11-12T08:00:00.000Z';
const stageTitle = hrbpCaseTemplate.stages[0].title;
const FIRST = 'PierwszaWersja: lista objawów rotacji bez danych liczbowych.';
const FEEDBACK = 'ZwrotnaOdAsesora: oddziel przyczyny od objawów i podaj dane.';
const REVISED = 'DrugaWersja: przyczyny rotacji potwierdzone danymi o absencji.';
const CHANGES = 'CoSieZmienilo: dodano tabelę przyczyn opartą na danych.';
const EVIDENCE = 'DowodZmianyTekst: tabela przyczyn w drugiej wersji pracy.';
const NOTE = 'NotatkaEkspertaZapis: konsultacja potwierdza plan zmiany.';

const data = {
  companies: [{ id: companyA, name: 'Firma A', owner_id: ids.owner }],
  company_members: [{ company_id: companyA, user_id: ids.recruiter, role: 'recruiter' }, { company_id: companyA, user_id: strangerRecruiter, role: 'recruiter' },
    { company_id: companyA, user_id: viewer, role: 'viewer' }],
  recruitments: [{ id: ids.recruitment, company_id: companyA, position_id: posA, status: 'open', name: 'Rekrutacja HRBP' }],
  positions: [{ id: posA, company_id: companyA, status: 'active', updated_at: ts }],
  candidates: [{ id: uuid(71), company_id: companyA, first_name: 'Anna', last_name: 'Finalistka' }, { id: uuid(72), company_id: companyA, first_name: 'Beata', last_name: 'Bezdowodu' }],
  applications: [{ id: appA, company_id: companyA, recruitment_id: ids.recruitment, candidate_id: uuid(71), status: 'in_progress' },
    { id: ids.applicationB, company_id: companyA, recruitment_id: ids.recruitment, candidate_id: uuid(72), status: 'in_progress' }],
  recruitment_shortlist_entries: [appA, ids.applicationB].map(application_id => ({ company_id: companyA, recruitment_id: ids.recruitment, application_id, removed_at: null })),
  latest_exercise_definitions: [],
};

// Mutable session read model. Finalist 1 starts without any second-attempt text.
let payload;
const who = { id: ids.owner };
const calls = [];
// SC-016u (#710): the active shortlist as the page reads it; `fail` = that read is refused.
const shortlist = { fail: false };
const allListed = data.recruitment_shortlist_entries;
const removedRow = application_id => ({ ...allListed[0], application_id, removed_at: ts });
function freshPayload(status = 'open') {
  const next = sessionPayload({ status });
  next.finalists[0].expertNotes = [];
  next.finalists[0].stages[0].entries = [];
  return next;
}
const at = () => new Date().toISOString();
const reject = (res, code, message) => { res.statusCode = code === '42501' ? 403 : 409; return res.end(JSON.stringify({ code, message })); };

// The stub applies only the rules the page's messages depend on; the real ones live in SQL.
function recordEntry(args, res) {
  const stage = payload.finalists[0].stages[0];
  const kinds = stage.entries.map(entry => entry.kind);
  const isAssessor = stage.pair.sheets.some(sheet => sheet.authorId === who.id);
  if (payload.session.status !== 'open') return reject(res, 'PT409', 'Session is not open');
  if (!data.recruitment_shortlist_entries.some(row => row.application_id === args.application && row.removed_at === null)) return reject(res, '42501', 'Finalist must be shortlisted');
  if (args.entry_kind === 'expert_consultation') {
    payload.finalists[0].expertNotes.push({ note: args.entry.note, authorId: who.id, createdAt: at() });
    return res.end(JSON.stringify(uuid(98)));
  }
  if (kinds.includes(args.entry_kind)) return reject(res, 'PT409', 'Entry already exists');
  if ((args.entry_kind === 'feedback' || args.entry_kind === 'change_proof') && !isAssessor) return reject(res, '42501', 'Assessor required');
  stage.entries.push({ kind: args.entry_kind, body: args.entry, authorId: who.id, createdAt: at() });
  return res.end(JSON.stringify(uuid(97)));
}

async function startStub(t) {
  const stub = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://stub');
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname === '/auth/v1/user') return res.end(JSON.stringify({ id: who.id, aud: 'authenticated', email: 'test@example.invalid' }));
    if (!url.pathname.startsWith('/rest/v1/')) { res.statusCode = 404; return res.end('{}'); }
    const name = url.pathname.split('/').at(-1);
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      const args = JSON.parse(Buffer.concat(chunks).toString() || '{}');
      if (name === 'ac_session_find') return res.end(JSON.stringify(ids.session));
      if (name === 'ac_session_read') return res.end(JSON.stringify(payload));
      if (name === 'ac_session_record_entry') { calls.push({ user: who.id, ...args }); return recordEntry(args, res); }
      // R3 SC-016m (O1): the reconciliation writes, refused like the SQL does when the session is not open.
      if (name === 'ac_record_reconciliation' || name === 'ac_confirm_reconciliation') {
        calls.push({ user: who.id, rpc: name, ...args });
        if (payload.session.status !== 'open') return reject(res, '42501', 'Session is not open');
        return res.end(name === 'ac_record_reconciliation' ? JSON.stringify(uuid(96)) : 'null');
      }
      res.statusCode = 404; return res.end(JSON.stringify({ code: 'PGRST202', message: 'unknown rpc' }));
    }
    if (name === 'recruitment_shortlist_entries' && shortlist.fail) return reject(res, '42501', 'synthetic shortlist outage');
    let rows = [...(data[name] ?? [])];
    for (const [key, value] of url.searchParams) {
      if (value.startsWith('eq.')) rows = rows.filter(row => String(row[key]) === value.slice(3));
      if (value.startsWith('gt.')) rows = rows.filter(row => String(row[key]) > value.slice(3));
      if (value === 'is.null') rows = rows.filter(row => row[key] === null);
    }
    res.end(JSON.stringify(req.headers.accept?.includes('application/vnd.pgrst.object+json') ? rows[0] ?? null : rows));
  });
  await new Promise(resolve => stub.listen(0, '127.0.0.1', resolve));
  t.after(() => { stub.closeAllConnections(); stub.close(); });
  return stub.address().port;
}

async function startNext(t, stubPort) {
  const reservation = createServer(); await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve));
  const port = reservation.address().port; await new Promise(resolve => reservation.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)], {
    env: { ...process.env, VERCEL_ENV: 'preview', AC_PAIRED_SHEETS_PREVIEW: 'true', SC19_LIVE_EXTENDED_PACKAGES_ENABLED: '', NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${stubPort}`,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'synthetic-public-key', NEXT_PUBLIC_SITE_URL: base },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = ''; child.stdout.on('data', chunk => logs += chunk); child.stderr.on('data', chunk => logs += chunk);
  t.after(() => child.kill());
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) {
    if (child.exitCode !== null) throw new Error(logs);
    try { ready = (await fetch(base)).ok; } catch { await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  assert.ok(ready, 'Next started');
  return base;
}

const cookieOf = user => {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const token = [Buffer.from('{}').toString('base64url'), Buffer.from(JSON.stringify({ sub: user, exp })).toString('base64url'), 'synthetic'].join('.');
  return 'sb-127-auth-token=base64-' + Buffer.from(JSON.stringify({ access_token: token, refresh_token: 'synthetic', expires_at: exp, expires_in: 3600, token_type: 'bearer', user: { id: user } })).toString('base64url');
};
const decode = value => value.replaceAll('&quot;', '"').replaceAll('&#x27;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
const attr = (tag, name) => { const match = tag.match(new RegExp(`\\s${name}="([^"]*)"`)); return match ? decode(match[1]) : undefined; };

// A finalist-1 / stage-1 section, or the finalist-1 expert block, of the rendered page.
const finalistOne = html => { const start = html.indexOf('Anna Finalistka</h3>'); assert.ok(start > 0, 'finalist 1 rendered'); return html.slice(start, html.indexOf('</article>', start)); };
const stageOne = html => { const part = finalistOne(html); const start = part.indexOf(`<h5>${stageTitle}</h5>`, part.indexOf('Etapy: arkusze')); assert.ok(start > 0, 'stage 1 rendered'); return part.slice(start, part.indexOf('</section>', start)); };
const stageThree = html => { const part = finalistOne(html); const title = `<h5>${hrbpCaseTemplate.stages[2].title}</h5>`; const start = part.indexOf(title, part.indexOf('Etapy: arkusze')); assert.ok(start > 0, 'stage 3 rendered'); return part.slice(start, part.indexOf('</section>', start)); };
const expertBlock = html => { const part = finalistOne(html); return part.slice(part.indexOf('Konsultacja eksperta')); };
const forms = part => [...part.matchAll(/<form[\s\S]*?<\/form>/g)].map(match => {
  const form = match[0];
  const hidden = [...form.matchAll(/<input[^>]*type="hidden"[^>]*>/g)].map(tag => [attr(tag[0], 'name'), attr(tag[0], 'value') ?? '']);
  return { legend: decode(form.match(/<legend>([\s\S]*?)<\/legend>/)?.[1].replaceAll('<!-- -->', '') ?? ''), hidden, fields: [...form.matchAll(/<(?:textarea|select)[^>]*name="([^"]+)"/g)].map(field => field[1]) };
});

test('R3 #276 HTTP: second attempt and expert note written through the real forms, with refusals', async t => {
  const stubPort = await startStub(t);
  const base = await startNext(t, stubPort);
  const page = `${base}/dashboard/${companyA}/recruitments/${ids.recruitment}/assessment-center`;
  const get = async user => {
    who.id = user;
    const res = await fetch(page, { redirect: 'manual', headers: { Cookie: cookieOf(user) } });
    return { res, html: (await res.text()).replaceAll('<!-- -->', '') };
  };
  // Submit a form like a browser without JavaScript: hidden action fields + the typed values.
  const submit = async (user, form, values) => {
    who.id = user;
    const body = new FormData();
    for (const [name, value] of form.hidden) body.append(name, value);
    for (const [name, value] of Object.entries(values)) body.append(name, value);
    const res = await fetch(page, { method: 'POST', body, redirect: 'manual', headers: { Cookie: cookieOf(user), Origin: base } });
    return { res, text: (await res.text()).replaceAll('<!-- -->', '') };
  };
  const formWith = (part, legend) => { const found = forms(part).find(form => form.legend === legend); assert.ok(found, `form "${legend}" present`); return found; };
  const noForm = (part, legend) => assert.ok(!forms(part).some(form => form.legend === legend), `form "${legend}" absent`);
  const reset = (status = 'open') => { payload = freshPayload(status); calls.length = 0; };
  reset();

  await t.test('first version: written once, shown, and the next steps do not exist before their predecessors', async () => {
    const before = await get(ids.owner);
    assert.equal(before.res.status, 200);
    assert.match(stageOne(before.html), /Pierwsza próba<\/dt><dd>brak danych<\/dd>/);
    for (const legend of ['Informacja zwrotna asesora', 'Zapisz poprawioną pracę', 'Dowód zmiany']) noForm(stageOne(before.html), legend);
    const first = formWith(stageOne(before.html), 'Zapisz pierwszą próbę');
    assert.deepEqual(first.fields, ['work']);
    await submit(ids.owner, first, { work: FIRST });
    assert.deepEqual(calls, [{ user: ids.owner, session: ids.session, application: appA, stage: ids.stage(0), entry_kind: 'first_attempt', entry: { work: FIRST } }]);
    const after = await get(ids.owner);
    assert.match(stageOne(after.html), new RegExp(`Pierwsza próba</dt><dd><span class="cv-text">${FIRST}</span>`));
    // Append-only: the form for the first version is gone and the same action is refused when replayed.
    noForm(stageOne(after.html), 'Zapisz pierwszą próbę');
    calls.length = 0;
    const replay = await submit(ids.owner, first, { work: 'PodmienionaWersja: próba nadpisania pierwszej pracy.' });
    assert.equal(calls.length, 1);
    assert.equal(replay.res.status, 200);
    assert.equal(payload.finalists[0].stages[0].entries.filter(entry => entry.kind === 'first_attempt').length, 1, 'the first version is stored once');
    assert.match(stageOne((await get(ids.owner)).html), new RegExp(FIRST));
    assert.doesNotMatch((await get(ids.owner)).html, /PodmienionaWersja/);
  });

  await t.test('feedback, revised work and proof of change, in order, by the assessor; the first version stays unchanged', async () => {
    reset();
    await submit(ids.owner, formWith(stageOne((await get(ids.owner)).html), 'Zapisz pierwszą próbę'), { work: FIRST });
    await submit(ids.owner, formWith(stageOne((await get(ids.owner)).html), 'Informacja zwrotna asesora'), { feedback: FEEDBACK });
    await submit(ids.owner, formWith(stageOne((await get(ids.owner)).html), 'Zapisz poprawioną pracę'), { work: REVISED });
    const proofForm = formWith(stageOne((await get(ids.owner)).html), 'Dowód zmiany');
    assert.deepEqual(proofForm.fields, ['changes', 'assessment', 'evidence']);
    await submit(ids.owner, proofForm, { changes: CHANGES, assessment: 'change_confirmed', evidence: EVIDENCE });
    assert.deepEqual(calls.map(call => [call.entry_kind, call.stage]), [['first_attempt', ids.stage(0)], ['feedback', ids.stage(0)], ['revised_attempt', ids.stage(0)], ['change_proof', ids.stage(0)]]);
    assert.deepEqual(calls[2].entry, { work: REVISED });
    assert.deepEqual(calls[3].entry, { changes: CHANGES, evidence: EVIDENCE, assessment: 'change_confirmed' });
    const part = stageOne((await get(ids.owner)).html);
    for (const [label, text] of [['Pierwsza próba', FIRST], ['Informacja zwrotna asesora', FEEDBACK], ['Poprawiona praca', REVISED]]) assert.match(part, new RegExp(`${label}</dt><dd><span class="cv-text">${text}</span>`));
    assert.match(part, /Dowód zmiany<\/dt><dd><strong>[^<]+<\/strong>\. Co się zmieniło: <span class="cv-text">CoSieZmienilo/);
    assert.match(part, new RegExp(`Dowód: <span class="cv-text">${EVIDENCE}`));
    for (const legend of ['Zapisz pierwszą próbę', 'Informacja zwrotna asesora', 'Zapisz poprawioną pracę', 'Dowód zmiany']) noForm(part, legend);
    // The report is evidence only: no points, no ranking position, no hire or reject suggestion.
    assert.doesNotMatch((await get(ids.owner)).html, /\bpunkt(y|ów)?\b|\bwynik łączny|rekomend|odrzuc|zatrudnij|miejsce \d/i);
  });

  // SC-016u (#710): F1, F2 and F5 of docs/checks/r3-r1-preview-shortlist-walk-2026-12-21.md.
  await t.test('SC-016u: a finalist off the shortlist is marked in the draft and in the open session; never removed or added back = no mark', async () => {
    const marked = /Ta osoba nie jest już na shortliście\./;
    const visible = html => html.replace(/<script[\s\S]*?<\/script>/g, '');
    const openForm = html => html.match(/<form(?:(?!<\/form>)[\s\S])*<legend>Otwarcie sesji<\/legend>[\s\S]*?<\/form>/)?.[0];
    try {
      for (const status of ['draft', 'open']) for (const user of [ids.owner, ids.recruiter]) {
        const label = `${status}, ${user === ids.owner ? 'owner' : 'recruiter'}`;
        reset(status);
        data.recruitment_shortlist_entries = allListed;
        const never = visible((await get(user)).html);
        assert.doesNotMatch(never, /nie jest już na shortliście|Poza shortlistą|Nie udało się sprawdzić shortlisty/, `never removed, ${label}`);
        assert.doesNotMatch(never, /krótk(iej|a|ą) li/, `one name for the shortlist, ${label}`);
        assert.equal(never.includes('Finalistów dodaje właściciel firmy.'), user !== ids.owner, `who adds finalists, ${label}`);

        data.recruitment_shortlist_entries = [removedRow(appA), allListed[1]];
        const removed = visible((await get(user)).html);
        assert.match(finalistOne(removed), marked, `removed, ${label}`);
        assert.equal(removed.match(/nie jest już na shortliście/g).length, 1, `only the removed finalist is marked, ${label}`);
        assert.ok(finalistOne(removed).includes(`/applications/${appA}/screening"`), `link to the shortlist, ${label}`);
        if (status === 'open') assert.match(finalistOne(removed), /Dopóki nie wróci na shortlistę, w tej sesji nie da się zapisać dla niej niczego nowego\. Wcześniejsze zapisy zostają\./);
        else assert.match(finalistOne(removed), user === ids.owner ? /Przed otwarciem sesji dodaj ją z powrotem do shortlisty albo usuń z sesji\./
          : /Przed otwarciem sesji dodaj ją z powrotem do shortlisty albo poproś właściciela firmy o usunięcie jej z sesji\./);
        const opening = openForm(removed);
        if (status === 'draft' && user === ids.owner) {
          assert.match(opening, /role="alert">Poza shortlistą: Anna Finalistka\. Po otwarciu sesji/);
          assert.match(opening, /<button>Otwórz sesję<\/button>/, 'opening is warned about, not blocked');
        } else assert.equal(opening, undefined, label);

        data.recruitment_shortlist_entries = [removedRow(appA), ...allListed];
        assert.doesNotMatch(visible((await get(user)).html), /nie jest już na shortliście|Poza shortlistą/, `added back, ${label}`);

        // A failed read is unknown, never "removed" and never "nobody left to add".
        shortlist.fail = true;
        const unknown = visible((await get(user)).html);
        shortlist.fail = false;
        assert.match(unknown, /Nie udało się sprawdzić shortlisty\. Odśwież stronę\./, `unknown, ${label}`);
        assert.doesNotMatch(unknown, /nie jest już na shortliście|Poza shortlistą|nie ma kolejnych osób/, `unknown, ${label}`);
        if (status === 'draft' && user === ids.owner) assert.match(openForm(unknown), /Nie wiadomo, czy wszyscy finaliści są nadal na shortliście\./);
      }
      // A viewer still gets nothing, and a closed session needs no shortlist at all.
      data.recruitment_shortlist_entries = [removedRow(appA), allListed[1]];
      reset('draft');
      const seen = await get(viewer);
      assert.equal(seen.res.status, 404); assert.doesNotMatch(seen.html, /Anna Finalistka|nie jest już na shortliście/);
      reset('closed');
      assert.doesNotMatch(visible((await get(ids.owner)).html), /nie jest już na shortliście|Nie udało się sprawdzić shortlisty|Finalistów dodaje/);
    } finally { data.recruitment_shortlist_entries = allListed; shortlist.fail = false; }
  });

  await t.test('SC-016u: an attempt or a note refused because of the shortlist names that reason', async () => {
    reset();
    const { html } = await get(ids.recruiter);
    const attempt = formWith(stageOne(html), 'Zapisz pierwszą próbę'), note = formWith(expertBlock(html), 'Dodaj notatkę z konsultacji eksperta');
    try {
      data.recruitment_shortlist_entries = [removedRow(appA), allListed[1]];
      for (const [form, values] of [[attempt, { work: FIRST }], [note, { note: NOTE }]]) {
        const refused = await submit(ids.recruiter, form, values);
        assert.match(refused.text, /role="alert">Nie zapisano, bo tej osoby nie ma teraz na shortliście\. Dodaj ją do shortlisty w nowej karcie, a potem wróć tutaj i zapisz ponownie\./, form.legend);
      }
      assert.equal(calls.length, 2);
      assert.deepEqual([payload.finalists[0].expertNotes, payload.finalists[0].stages[0].entries], [[], []]);
    } finally { data.recruitment_shortlist_entries = allListed; }
  });

  await t.test('proof "insufficient data" is stored without evidence text and shown as "brak danych"', async () => {
    reset();
    await submit(ids.owner, formWith(stageOne((await get(ids.owner)).html), 'Zapisz pierwszą próbę'), { work: FIRST });
    await submit(ids.owner, formWith(stageOne((await get(ids.owner)).html), 'Informacja zwrotna asesora'), { feedback: FEEDBACK });
    await submit(ids.owner, formWith(stageOne((await get(ids.owner)).html), 'Zapisz poprawioną pracę'), { work: REVISED });
    await submit(ids.owner, formWith(stageOne((await get(ids.owner)).html), 'Dowód zmiany'), { changes: CHANGES, assessment: 'insufficient_data', evidence: 'PowinnoZnikac: tekst nie może zostać zapisany.' });
    assert.equal(calls.at(-1).entry.evidence, '');
    assert.equal(calls.at(-1).entry.assessment, 'insufficient_data');
    const part = stageOne((await get(ids.owner)).html);
    assert.match(part, /Dowód: brak danych/); assert.doesNotMatch(part, /PowinnoZnikac/);
  });

  await t.test('expert note: any editor appends, it shows in the report, earlier notes stay', async () => {
    reset();
    const form = formWith(expertBlock((await get(ids.owner)).html), 'Dodaj notatkę z konsultacji eksperta');
    assert.deepEqual(form.fields, ['note']);
    await submit(ids.owner, form, { note: NOTE });
    assert.deepEqual(calls, [{ user: ids.owner, session: ids.session, application: appA, stage: null, entry_kind: 'expert_consultation', entry: { note: NOTE } }]);
    const part = expertBlock((await get(ids.owner)).html);
    assert.match(part, new RegExp(`<span class="cv-text">${NOTE}</span>`));
    assert.doesNotMatch(part, /brak danych/);
    await submit(ids.recruiter, formWith(expertBlock((await get(ids.recruiter)).html), 'Dodaj notatkę z konsultacji eksperta'), { note: 'DrugaNotatka: ustalenia z konsultacji z ekspertem.' });
    const both = expertBlock((await get(ids.owner)).html);
    assert.match(both, new RegExp(NOTE)); assert.match(both, /DrugaNotatka/);
    // Also visible to the other assessor in the report.
    assert.match(expertBlock((await get(ids.recruiter)).html), new RegExp(NOTE));
  });

  await t.test('roles: a recruiter outside the pair gets no feedback or proof form and a replayed action is refused; a viewer sees nothing and cannot write', async () => {
    reset();
    const owner = await get(ids.owner);
    await submit(ids.owner, formWith(stageOne(owner.html), 'Zapisz pierwszą próbę'), { work: FIRST });
    const feedbackForm = formWith(stageOne((await get(ids.owner)).html), 'Informacja zwrotna asesora');
    // A recruiter of the company who is not an assessor of this stage: no assessor-only form.
    const stranger = await get(strangerRecruiter);
    assert.equal(stranger.res.status, 200);
    noForm(stageOne(stranger.html), 'Informacja zwrotna asesora');
    // ...and replaying the owner's form as that user is refused with the assessor message, nothing stored.
    calls.length = 0;
    const refused = await submit(strangerRecruiter, feedbackForm, { feedback: 'ObcaInformacja: asesor spoza pary próbuje dodać zwrot.' });
    assert.equal(calls.length, 1);
    assert.doesNotMatch((await get(ids.owner)).html, /ObcaInformacja/);
    assert.equal(payload.finalists[0].stages[0].entries.filter(entry => entry.kind === 'feedback').length, 0);
    assert.equal(refused.res.status, 200);
    // A viewer: the page does not exist for them (404), and a replayed action never reaches the database.
    const seen = await get(viewer);
    assert.equal(seen.res.status, 404);
    assert.doesNotMatch(seen.html, /Anna Finalistka|PierwszaWersja|Dodaj notatkę/);
    calls.length = 0;
    const noteForm = formWith(expertBlock((await get(ids.owner)).html), 'Dodaj notatkę z konsultacji eksperta');
    const denied = await submit(viewer, noteForm, { note: 'NotatkaWidza: widz nie może zapisywać notatek.' });
    assert.deepEqual(calls, [], 'a viewer never reaches ac_session_record_entry');
    assert.equal(denied.res.status, 404, 'the viewer gets the not-found page, not a form result');
    assert.deepEqual(payload.finalists[0].expertNotes, []);
  });

  await t.test('a closed session shows the written evidence but offers no form, and a replayed action writes nothing', async () => {
    reset();
    await submit(ids.owner, formWith(stageOne((await get(ids.owner)).html), 'Zapisz pierwszą próbę'), { work: FIRST });
    const open = await get(ids.owner);
    const noteForm = formWith(expertBlock(open.html), 'Dodaj notatkę z konsultacji eksperta');
    const feedbackForm = formWith(stageOne(open.html), 'Informacja zwrotna asesora');
    payload.session.status = 'closed'; payload.session.closedAt = '2026-11-12T10:00:00+00:00';
    const closed = await get(ids.owner);
    assert.equal(closed.res.status, 200);
    assert.match(stageOne(closed.html), new RegExp(FIRST));
    assert.deepEqual(forms(finalistOne(closed.html)).filter(form => ['Informacja zwrotna asesora', 'Dodaj notatkę z konsultacji eksperta', 'Zapisz pierwszą próbę'].includes(form.legend)), []);
    calls.length = 0;
    for (const [form, values] of [[noteForm, { note: 'PoZamknieciu: notatka po zamknięciu sesji.' }], [feedbackForm, { feedback: 'PoZamknieciu: zwrot po zamknięciu sesji.' }]]) await submit(ids.owner, form, values);
    assert.equal(calls.length, 2);
    assert.doesNotMatch((await get(ids.owner)).html, /PoZamknieciu/);
    assert.deepEqual(payload.finalists[0].expertNotes, []);
  });

  // R3 SC-016m (O1 from docs/checks/r3-preview-second-attempt-2026-12-19.md): the reconciliation
  // and the answer to it follow the session status like every other write form.
  await t.test('O1: a closed session hides the reconciliation and answer forms, says why, and a replayed save is still refused', async () => {
    reset();
    payload.finalists[0].stages[0].pair.reconciliation = null; // stage 1: no reconciliation yet; stage 3: recorded by the owner, awaiting the recruiter
    const CLOSED = 'Sesja jest zamknięta — zapis nie jest możliwy.';
    const ownerOpen = await get(ids.owner), recruiterOpen = await get(ids.recruiter);
    const reconcileForm = formWith(stageOne(ownerOpen.html), 'Uzgodnienie ocen');
    formWith(stageOne(recruiterOpen.html), 'Uzgodnienie ocen');
    const answerForm = formWith(stageThree(recruiterOpen.html), 'Odpowiedź na zapis uzgodnienia');
    noForm(stageThree(ownerOpen.html), 'Odpowiedź na zapis uzgodnienia');
    for (const html of [ownerOpen.html, recruiterOpen.html]) assert.doesNotMatch(finalistOne(html), new RegExp(CLOSED));

    payload.session.status = 'closed'; payload.session.closedAt = '2026-11-12T10:00:00+00:00';
    const ownerClosed = await get(ids.owner), recruiterClosed = await get(ids.recruiter), stranger = await get(strangerRecruiter);
    for (const html of [ownerClosed.html, recruiterClosed.html]) {
      noForm(stageOne(html), 'Uzgodnienie ocen');
      noForm(stageThree(html), 'Odpowiedź na zapis uzgodnienia');
      assert.match(stageOne(html), new RegExp(CLOSED), 'an assessor sees why there is no form');
    }
    assert.match(stageThree(recruiterClosed.html), new RegExp(CLOSED), 'the assessor who still had to answer sees why');
    assert.doesNotMatch(stageThree(ownerClosed.html), new RegExp(CLOSED), 'the author of the record had nothing left to do there');
    assert.doesNotMatch(stageOne(stranger.html), new RegExp(CLOSED), 'no notice for someone outside the pair');
    // The recorded reconciliation of stage 3 stays readable in the report after closing.
    assert.match(finalistOne(ownerClosed.html), /OpisRozbieznosci/);

    // Replaying the forms captured while open: the action still asks the database, which refuses; nothing is stored.
    calls.length = 0;
    const replayed = await submit(ids.owner, reconcileForm, { outcome: 'agreed', rating: 'meets', note: 'PoZamknieciuUzgodnienie: zapis po zamknięciu sesji.' });
    const answered = await submit(ids.recruiter, answerForm, { verdict: 'confirmed' });
    assert.deepEqual(calls.map(call => call.rpc), ['ac_record_reconciliation', 'ac_confirm_reconciliation']);
    for (const response of [replayed, answered]) assert.equal(response.res.status, 200);
    assert.equal(payload.finalists[0].stages[0].pair.reconciliation, null);
    assert.equal(payload.finalists[0].stages[2].pair.reconciliation.confirmation, null);
    assert.doesNotMatch((await get(ids.owner)).html, /PoZamknieciuUzgodnienie/);
  });
});
