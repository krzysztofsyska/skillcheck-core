import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import vm from 'node:vm';
import { candidateDocument } from '../lib/competency-candidate-document.ts';
import { polishDateTime } from '../lib/polish-date-time.ts';

// The candidate asks to submit, then confirms. Nothing is awaited in between, so callers see the check start.
const submit = get => { get('submit').onclick(); return get('confirm').onclick(); };

test('candidate can open an invitation, start, save and submit one attempt', async () => {
  const nodes = new Map();
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, { focus() {} });
    return nodes.get(id);
  };
  const requests = [];
  const token = 'a'.repeat(64);
  let ready;
  let cleaned;
  const replies = {
    bootstrap: { csrf: 'preflight' }, exchange: { csrf: 'session' },
    inspect: { state: 'not_started', durationMinutes: 15 },
    start: { state: 'in_progress', deadlineAt: new Date(Date.now() + 900000).toISOString(),
      test: { title: 'Diagnoza', instructions: 'Ustal przyczynę', expectedOutput: 'Plan' },
      draft: { text: 'Pierwsza hipoteza', version: 2 } },
    save: { version: 3 }, submit: { state: 'submitted' },
  };
  const html = candidateDocument('a'.repeat(24));
  vm.runInNewContext(html.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1], {
    location: { hash: '#grant=' + token, pathname: '/zadanie-kompetencyjne' },
    history: { replaceState: (_, __, path) => { cleaned = path; } },
    document: { getElementById: get, addEventListener: (_, fn) => { ready = fn; } },
    crypto: { randomUUID: () => 'request-id' },
    fetch: async (url, init) => {
      assert.equal(cleaned, '/zadanie-kompetencyjne');
      assert.equal(url, '/api/competency/attempt');
      const body = JSON.parse(init.body);
      requests.push(body);
      const reply = replies[body.operation];
      // From here the server reports the attempt with the draft version it stored.
      if (body.operation === 'start') replies.inspect = reply;
      if (body.operation === 'save') replies.inspect = { ...replies.inspect, draft: { text: body.draft, version: reply.version } };
      return { ok: true, json: async () => reply };
    },
  });
  ready();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(get('start').hidden, false);
  await get('begin').onclick();
  assert.equal(get('answer').value, 'Pierwsza hipoteza');
  get('answer').value = 'Odpowiedź';
  await get('save').onclick();
  await submit(get);
  assert.deepEqual(requests.map(row => row.operation), ['bootstrap','exchange','inspect','start','save','inspect','submit']);
  assert.equal(requests[1].token, token);
  assert.equal(requests[4].expectedVersion, 2);
  assert.equal(requests[6].answer.workSample, 'Odpowiedź');
  assert.equal(get('receipt').hidden, false);
  assert.equal(get('answer').value, '');
});


test('uncertain save or submit preserves a selectable copy and never retries the mutation', async () => {
  for (const operation of ['save', 'submit']) {
    const nodes = new Map();
    const get = id => {
      if (!nodes.has(id)) nodes.set(id, { focus() {} });
      return nodes.get(id);
    };
    const requests = [];
    let ready;
    const html = candidateDocument('b'.repeat(24));
    vm.runInNewContext(html.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1], {
      location: { hash: '', pathname: '/zadanie-kompetencyjne' },
      history: { replaceState() {} },
      document: { getElementById: get, addEventListener: (_, fn) => { ready = fn; } },
      crypto: { randomUUID: () => 'unique-request' },
      fetch: async (_, init) => {
        const body = JSON.parse(init.body);
        requests.push(body.operation);
        if (body.operation === operation) return { ok: false, status: 503 };
        const values = {
          bootstrap: { csrf: 'session' },
          inspect: { state: 'not_started', durationMinutes: 15 },
          start: {
            state: 'in_progress', deadlineAt: new Date(Date.now() + 900000).toISOString(),
            test: { title: 'Diagnoza', instructions: 'Ustal przyczynę', expectedOutput: 'Plan' },
            draft: { text: '', version: 1 },
          },
        };
        const started = requests.includes('start');
        return { ok: true, json: async () => values[started && body.operation === 'inspect' ? 'start' : body.operation] };
      },
    });
    ready();
    await new Promise(resolve => setImmediate(resolve));
    await get('begin').onclick();
    get('answer').value = 'Odpowiedź przygotowana przed awarią.';
    await (operation === 'submit' ? submit(get) : get(operation).onclick());
    assert.equal(get('answer').value, 'Odpowiedź przygotowana przed awarią.');
    assert.equal(get('recovery').hidden, false);
    assert.equal(get('recovery-text').value, 'Odpowiedź przygotowana przed awarią.');
    assert.equal(get('controls').disabled, true);
    assert.equal(requests.filter(value => value === operation).length, 1);
    assert.match(get('message').textContent, /Zachowaj treść i odśwież stronę/);
  }
});

// Opens the candidate page with an in-progress attempt and returns what the page shows.
// Self-contained on purpose: it is also serialised into a child process with another device zone.
async function deadlineHarness(candidateDocumentFn, vmModule, deadlineAt) {
  const nodes = new Map();
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, { focus() {} });
    return nodes.get(id);
  };
  let ready;
  const html = candidateDocumentFn('c'.repeat(24));
  vmModule.runInNewContext(html.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1], {
    location: { hash: '', pathname: '/zadanie-kompetencyjne' },
    history: { replaceState() {} },
    document: { getElementById: get, addEventListener: (_, fn) => { ready = fn; } },
    crypto: { randomUUID: () => 'request-id' },
    fetch: async (_, init) => {
      const body = JSON.parse(init.body);
      const values = {
        bootstrap: { csrf: 'session' },
        inspect: {
          state: 'in_progress', deadlineAt,
          test: { title: 'Diagnoza', instructions: 'Ustal przyczynę', expectedOutput: 'Plan' },
          draft: { text: '', version: 1 },
        },
      };
      return { ok: true, json: async () => values[body.operation] };
    },
  });
  ready();
  await new Promise(resolve => setImmediate(resolve));
  return { until: get('until').textContent, message: get('message').textContent, workHidden: get('work').hidden };
}

// Runs the same harness in a fresh Node process whose device clock is in another time zone.
function deadlineInDeviceZone(deadlineAt, zone) {
  const libUrl = new URL('../lib/competency-candidate-document.ts', import.meta.url).href;
  const code = `
    import vm from 'node:vm';
    import { candidateDocument } from ${JSON.stringify(libUrl)};
    const deadlineHarness = ${deadlineHarness.toString()};
    const result = await deadlineHarness(candidateDocument, vm, process.env.DEADLINE_AT);
    process.stdout.write(JSON.stringify(result));
  `;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', code], {
    env: { ...process.env, TZ: zone, DEADLINE_AT: deadlineAt },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return JSON.parse(out);
}

test('candidate deadline is shown in Polish time with the zone named, in winter', async () => {
  const deadlineAt = '2027-01-10T10:00:00.000Z';
  const shown = await deadlineHarness(candidateDocument, vm, deadlineAt);
  assert.equal(shown.until, '10 stycznia 2027 11:00 (czasu polskiego)');
  assert.equal(shown.until, polishDateTime(deadlineAt));
});

test('candidate deadline is shown in Polish time with the zone named, in summer', async () => {
  const deadlineAt = '2027-07-10T09:00:00.000Z';
  const shown = await deadlineHarness(candidateDocument, vm, deadlineAt);
  assert.equal(shown.until, '10 lipca 2027 11:00 (czasu polskiego)');
  assert.equal(shown.until, polishDateTime(deadlineAt));
});

test('candidate deadline does not follow the device time zone', async () => {
  for (const deadlineAt of ['2027-01-10T10:00:00.000Z', '2027-07-10T09:00:00.000Z']) {
    const expected = polishDateTime(deadlineAt);
    const fromDevice = deadlineInDeviceZone(deadlineAt, 'America/New_York');
    assert.equal(fromDevice.until, expected);
    assert.equal(fromDevice.workHidden, false);
    assert.doesNotMatch(fromDevice.until, /05:00|04:00|\b10\.0[17]\.2027/);
  }
});

test('unreadable candidate deadline still ends in the current error and shows no time', async () => {
  const shown = await deadlineHarness(candidateDocument, vm, 'nie-data');
  assert.ok(!shown.until);
  assert.equal(shown.workHidden, true);
  assert.match(shown.message, /Nie udało się potwierdzić operacji/);
});

// Runs the page script with scripted server replies. A number is an HTTP status, 'network' a rejected
// fetch, 'malformed' a reply whose JSON cannot be read; anything else is a JSON body. After the start,
// inspect answers with the attempt and the last stored draft; `check` replaces that answer.
async function openCandidatePage({ hash = '', replies = {}, edit }) {
  const nodes = new Map();
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, { focus() {} });
    return nodes.get(id);
  };
  const requests = [];
  const defaults = {
    bootstrap: { csrf: 'session' },
    exchange: { csrf: 'session' },
    inspect: { state: 'not_started', durationMinutes: 15 },
    start: {
      state: 'in_progress', deadlineAt: new Date(Date.now() + 900000).toISOString(),
      test: { title: 'Diagnoza', instructions: 'Ustal przyczynę', expectedOutput: 'Plan' },
      draft: { text: 'Szkic', version: 1 },
    },
    save: { version: 2 },
    submit: { state: 'submitted' },
  };
  let ready, stored;
  const html = candidateDocument('e'.repeat(24));
  const context = {
    location: { hash, pathname: '/zadanie-kompetencyjne' },
    history: { replaceState() {} },
    document: { getElementById: get, addEventListener: (_, fn) => { ready = fn; } },
    crypto: { randomUUID: () => 'request-id' },
    fetch: async (_, init) => {
      const { operation, draft } = JSON.parse(init.body);
      requests.push(operation);
      const reply = operation === 'inspect' && stored ? replies.check ?? stored : replies[operation] ?? defaults[operation];
      if (operation === 'start' && reply?.draft) stored = reply;
      if (operation === 'save' && reply?.version) stored = { ...stored, draft: { text: draft, version: reply.version } };
      if (reply === 'network') throw new TypeError('Failed to fetch');
      if (typeof reply === 'number') return { ok: false, status: reply };
      return {
        ok: true,
        json: async () => {
          if (reply === 'malformed') throw new SyntaxError('Unexpected end of JSON input');
          return reply;
        },
      };
    },
  };
  vm.runInNewContext(html.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1], context);
  ready();
  await new Promise(resolve => setImmediate(resolve));
  if (edit) await edit(get);
  // What a leaving browser would do: true when the page wants the leave question.
  const asks = () => {
    let prevented = false;
    context.onbeforeunload?.({ preventDefault: () => { prevented = true; } });
    return prevented;
  };
  return { get, requests, asks, message: () => get('message').textContent };
}

const textDraftSaved = 'Szkic zapisany. Odpowiedź nie jest jeszcze wysłana.';
const linkHash = 'grant=' + 'f'.repeat(64);
const textOpening409 = 'Stan zadania zmienił się lub czas minął. Zachowaj swoją odpowiedź i odśwież stronę.';
const textGeneric = 'Nie udało się potwierdzić operacji. Zachowaj treść i odśwież stronę, aby sprawdzić stan.';
const textIncomplete = 'Ten link jest niepełny. Otwórz go jeszcze raz z wiadomości albo skopiuj w całości.';
const textUsedLink = 'Ten link nie działa albo był już użyty. Jeśli otwierasz go ponownie w tej samej przeglądarce, odśwież stronę, aby wrócić do zadania. Jeśli to nie pomoże, napisz do osoby, która przysłała link.';
const textRetryLater = 'Nie udało się teraz otworzyć zadania. Odczekaj minutę i otwórz link z wiadomości jeszcze raz.';
const textNeedLink = 'Aby otworzyć zadanie, użyj linku z wiadomości.';
const textNotAvailable = 'Zadanie nie jest teraz dostępne. Napisz do osoby, która przysłała link.';
const textNotSaved = 'Zadanie nie jest teraz dostępne i tej zmiany nie zapisano. Skopiuj swoją odpowiedź i napisz do osoby, która przysłała link.';

test('opening with a link shows the matching next step and never retries', async () => {
  const cases = [
    { name: 'incomplete link', hash: '#grant=abc', requests: [], text: textIncomplete },
    { name: 'link with wrong length', hash: '#grant=' + 'f'.repeat(63), requests: [], text: textIncomplete },
    { name: 'exchange 404 (used or dead link)', hash: '#' + linkHash, replies: { exchange: 404 },
      requests: ['bootstrap', 'exchange'], text: textUsedLink },
    { name: 'exchange 409', hash: '#' + linkHash, replies: { exchange: 409 }, requests: ['bootstrap', 'exchange'], text: textRetryLater },
    { name: 'exchange 429', hash: '#' + linkHash, replies: { exchange: 429 }, requests: ['bootstrap', 'exchange'], text: textRetryLater },
    { name: 'exchange 503', hash: '#' + linkHash, replies: { exchange: 503 }, requests: ['bootstrap', 'exchange'], text: textRetryLater },
    { name: 'exchange network error', hash: '#' + linkHash, replies: { exchange: 'network' }, requests: ['bootstrap', 'exchange'], text: textRetryLater },
    { name: 'exchange 403', hash: '#' + linkHash, replies: { exchange: 403 }, requests: ['bootstrap', 'exchange'], text: textRetryLater },
    { name: 'bootstrap 503', hash: '#' + linkHash, replies: { bootstrap: 503 }, requests: ['bootstrap'], text: textRetryLater },
    { name: 'bootstrap network error', hash: '#' + linkHash, replies: { bootstrap: 'network' }, requests: ['bootstrap'], text: textRetryLater },
    { name: 'bootstrap 404 with link', hash: '#' + linkHash, replies: { bootstrap: 404 }, requests: ['bootstrap'], text: textRetryLater },
    { name: 'inspect 403 without link', hash: '', replies: { inspect: 403 }, requests: ['bootstrap', 'inspect'], text: textNeedLink },
    { name: 'inspect 404 without link', hash: '', replies: { inspect: 404 }, requests: ['bootstrap', 'inspect'], text: textNotAvailable },
    { name: 'inspect 404 after exchange', hash: '#' + linkHash, replies: { inspect: 404 },
      requests: ['bootstrap', 'exchange', 'inspect'], text: textNotAvailable },
    { name: 'inspect 409 keeps today text', hash: '', replies: { inspect: 409 }, requests: ['bootstrap', 'inspect'], text: textOpening409 },
    { name: 'inspect 503 keeps today text', hash: '', replies: { inspect: 503 }, requests: ['bootstrap', 'inspect'], text: textGeneric },
    { name: 'inspect network error keeps today text', hash: '', replies: { inspect: 'network' }, requests: ['bootstrap', 'inspect'], text: textGeneric },
    { name: 'malformed inspect reply keeps today text', hash: '', replies: { inspect: 'malformed' }, requests: ['bootstrap', 'inspect'], text: textGeneric },
    { name: 'malformed exchange reply keeps today text with link', hash: '#' + linkHash, replies: { exchange: 'malformed' },
      requests: ['bootstrap', 'exchange'], text: textGeneric },
    { name: 'bootstrap 503 without link keeps today text', hash: '', replies: { bootstrap: 503 }, requests: ['bootstrap'], text: textGeneric },
  ];
  for (const row of cases) {
    const page = await openCandidatePage({ hash: row.hash, replies: row.replies });
    assert.equal(page.message(), row.text, row.name);
    assert.deepEqual(page.requests, row.requests, row.name);
    assert.equal(page.get('controls').disabled, true, row.name);
    assert.notEqual(page.get('recovery').hidden, false, row.name);
    assert.doesNotMatch(page.message(), /lista|shortlist|odwoł|unieważ|wygas|revok|expir/i, row.name);
  }
});

test('start 404 shows the not available text, and other start failures keep today text', async () => {
  const cases = [
    { name: 'start 404', replies: { start: 404 }, text: textNotAvailable },
    { name: 'start 409 keeps today text', replies: { start: 409 }, text: textOpening409 },
    { name: 'start 503 keeps today text', replies: { start: 503 }, text: textGeneric },
    { name: 'start network error keeps today text', replies: { start: 'network' }, text: textGeneric },
    { name: 'malformed start reply keeps today text', replies: { start: 'malformed' }, text: textGeneric },
  ];
  for (const row of cases) {
    const page = await openCandidatePage({
      replies: row.replies,
      edit: get => get('begin').onclick(),
    });
    assert.equal(page.message(), row.text, row.name);
    assert.deepEqual(page.requests, ['bootstrap', 'inspect', 'start'], row.name);
  }
});

test('save or submit 404 says nothing was saved and keeps the recovery copy', async () => {
  for (const operation of ['save', 'submit']) {
    const page = await openCandidatePage({
      replies: { [operation]: 404 },
      edit: async get => {
        await get('begin').onclick();
        get('answer').value = 'Odpowiedź wpisana przed zmianą stanu.';
        await (operation === 'submit' ? submit(get) : get(operation).onclick());
      },
    });
    assert.equal(page.message(), textNotSaved, operation);
    assert.equal(page.get('recovery').hidden, false, operation);
    assert.equal(page.get('recovery-text').value, 'Odpowiedź wpisana przed zmianą stanu.', operation);
    assert.equal(page.get('controls').disabled, true, operation);
    assert.equal(page.requests.filter(value => value === operation).length, 1, operation);
  }
});

test('save or submit keep today texts for 409, 503, network and malformed replies', async () => {
  const cases = [
    ['save', 409, textOpening409], ['save', 503, textGeneric], ['save', 'network', textGeneric], ['save', 'malformed', textGeneric],
    ['submit', 409, textOpening409], ['submit', 503, textGeneric], ['submit', 'network', textGeneric], ['submit', 'malformed', textGeneric],
  ];
  for (const [operation, reply, text] of cases) {
    const page = await openCandidatePage({
      replies: { [operation]: reply },
      edit: async get => {
        await get('begin').onclick();
        get('answer').value = 'Odpowiedź';
        await (operation === 'submit' ? submit(get) : get(operation).onclick());
      },
    });
    assert.equal(page.message(), text, `${operation} ${reply}`);
    assert.equal(page.get('recovery').hidden, false, `${operation} ${reply}`);
    assert.equal(page.requests.filter(value => value === operation).length, 1, `${operation} ${reply}`);
  }
});

test('leave question and visible status follow the text the server confirmed', async () => {
  const page = await openCandidatePage({ edit: get => get('begin').onclick() });
  const { get, asks } = page;
  const type = text => { get('answer').value = text; get('answer').oninput?.(); };
  const status = () => get('unsaved').textContent;
  assert.equal(asks(), false, 'restored draft, nothing typed');
  assert.match(status(), /^Brak niezapisanych zmian\..*przepadnie/);
  type('Nowa treść');
  assert.equal(asks(), true, 'typed');
  assert.match(status(), /^Masz niezapisane zmiany\. Przepadną/);
  type('Szkic');
  assert.equal(asks(), false, 'back to the confirmed text');
  type('Nowa treść');
  const saving = get('save').onclick();
  assert.equal(asks(), true, 'save in progress');
  assert.match(status(), /Nie zamykaj strony/);
  await saving;
  assert.equal(asks(), false, 'saved');
  assert.match(status(), /^Brak niezapisanych zmian/);
  type('Nowa treść i ciąg dalszy');
  assert.equal(asks(), true, 'typed again');
  const submitting = submit(get);
  assert.equal(asks(), true, 'submission in progress');
  await submitting;
  assert.equal(asks(), false, 'submitted');
});

test('only the exact text sent counts as saved', async () => {
  const page = await openCandidatePage({ edit: async get => {
    await get('begin').onclick();
    get('answer').value = 'Wysłana treść';
    const saving = get('save').onclick();
    get('answer').value = 'Wysłana treść i dopisek';
    await saving;
  } });
  assert.equal(page.message(), textDraftSaved);
  assert.equal(page.asks(), true);
  assert.match(page.get('unsaved').textContent, /^Masz niezapisane zmiany/);
});

test('an unconfirmed save or submission keeps the leave question, even for text saved before', async () => {
  for (const operation of ['save', 'submit']) for (const reply of [404, 409, 503, 'network', 'malformed']) {
    for (const text of ['Odpowiedź', 'Szkic']) {
      const page = await openCandidatePage({
        replies: { [operation]: reply },
        edit: async get => {
          await get('begin').onclick();
          get('answer').value = text;
          await (operation === 'submit' ? submit(get) : get(operation).onclick());
        },
      });
      const name = `${operation} ${reply} ${text}`;
      assert.equal(page.asks(), true, name);
      assert.match(page.get('unsaved').textContent, /^Nie mamy potwierdzenia/, name);
      assert.equal(page.get('recovery-text').value, text, name);
    }
  }
});

const attempt = (text, version) => ({
  state: 'in_progress', deadlineAt: new Date(Date.now() + 900000).toISOString(),
  test: { title: 'Diagnoza', instructions: 'Ustal przyczynę', expectedOutput: 'Plan' }, draft: { text, version },
});
const submitText = (text, save) => async get => {
  await get('begin').onclick();
  get('answer').value = text;
  if (save) await get('save').onclick();
  await submit(get);
};

test('SC-014ak: an unchanged draft version is checked once and the answer is submitted once', async () => {
  for (const save of [false, true]) {
    const page = await openCandidatePage({ edit: submitText('Odpowiedź', save) });
    assert.deepEqual(page.requests, ['bootstrap', 'inspect', 'start', ...(save ? ['save'] : []), 'inspect', 'submit']);
    assert.equal(page.message(), 'Odpowiedź została przyjęta.');
    assert.equal(page.get('receipt').hidden, false);
    assert.equal(page.asks(), false);
  }
});

test('SC-014ak: a changed draft, an earlier submission or a failed check submits nothing and keeps the text', async () => {
  const failed = /^Nie wysłaliśmy tej odpowiedzi, bo nie udało się sprawdzić stanu zadania\. Skopiuj ją, odśwież stronę, wklej/;
  const cases = [
    ['newer draft', attempt('Nowszy tekst z innej karty', 2), /^Nie wysłaliśmy tej odpowiedzi\. W innej karcie.*Skopiuj swój tekst, odśwież stronę/],
    ['already submitted', { state: 'submitted' }, /^Nie wysłaliśmy tekstu z tej karty, bo .* została już wysłana wcześniej/],
    ['not available', 404, /^Nie wysłaliśmy tej odpowiedzi: zadanie nie jest teraz dostępne lub czas minął\. Skopiuj ją/],
    ...[403, 409, 429, 503, 'network', 'malformed'].map(reply => ['check ' + reply, reply, failed]),
    ['reply without a draft', { state: 'in_progress' }, failed],
    ['unexpected state', { state: 'not_started', durationMinutes: 15 }, failed],
  ];
  // 'Szkic' is the text this tab knows as saved, so the leave question must not rely on a visible change.
  for (const [name, check, text] of cases) for (const typed of ['Starszy tekst z tej karty', 'Szkic']) {
    const page = await openCandidatePage({
      replies: { check },
      edit: submitText(typed),
    });
    assert.deepEqual(page.requests, ['bootstrap', 'inspect', 'start', 'inspect'], name);
    assert.match(page.message(), text, name);
    assert.doesNotMatch(page.message(), /przyjęta/, name);
    assert.notEqual(page.get('receipt').hidden, false, name);
    assert.equal(page.get('answer').value, typed, name);
    assert.equal(page.get('recovery').hidden, false, name);
    assert.equal(page.get('recovery-text').value, typed, name);
    assert.equal(page.get('controls').disabled, true, name);
    assert.equal(page.asks(), true, name);
    assert.match(page.get('unsaved').textContent, /^Nie mamy potwierdzenia/, name);
  }
});

test('SC-014ak: the leave question covers the check, and an empty answer is not checked', async () => {
  const page = await openCandidatePage({ edit: get => get('begin').onclick() });
  const { get } = page;
  get('answer').value = '  ';
  await get('submit').onclick();
  assert.equal(page.message(), 'Wpisz odpowiedź przed wysłaniem.');
  assert.deepEqual(page.requests, ['bootstrap', 'inspect', 'start']);
  get('answer').value = 'Szkic';
  const submitting = submit(get);
  assert.deepEqual(page.requests.slice(3), ['inspect']);
  assert.equal(page.asks(), true, 'saved text, check in progress');
  await submitting;
  assert.equal(page.requests.at(-1), 'submit');
});

test('SC-014al: one click on submit sends nothing; going back keeps the text, confirming submits once', async () => {
  const page = await openCandidatePage({ edit: get => get('begin').onclick() });
  const { get } = page, opened = ['bootstrap', 'inspect', 'start'], focused = [];
  for (const id of ['answer', 'confirmation', 'confirm', 'cancel']) get(id).focus = () => focused.push(id);
  get('answer').value = 'Odpowiedź';
  await get('submit').onclick();
  await get('submit').onclick();
  assert.deepEqual(page.requests, opened);
  assert.equal(get('confirmation').hidden, false);
  assert.match(page.message(), /nie jest jeszcze wysłana/);
  assert.deepEqual(focused, ['confirmation', 'confirmation'], 'never the confirming button');
  await get('cancel').onclick();
  assert.deepEqual(page.requests, opened);
  assert.equal(get('confirmation').hidden, true);
  assert.equal(get('answer').value, 'Odpowiedź');
  assert.match(page.message(), /^Odpowiedź nie została wysłana/);
  assert.equal(focused.at(-1), 'answer');
  assert.equal(page.asks(), true, 'the text is still not saved');
  await get('submit').onclick();
  const sending = get('confirm').onclick();
  await get('confirm').onclick();
  await get('submit').onclick();
  assert.equal(get('confirmation').hidden, true, 'closed and not reopened while sending');
  await sending;
  assert.deepEqual(page.requests, [...opened, 'inspect', 'submit']);
  assert.equal(page.message(), 'Odpowiedź została przyjęta.');
});

test('SC-014al: an empty answer opens no confirmation; editing or saving a draft closes it', async () => {
  const page = await openCandidatePage({ edit: get => get('begin').onclick() });
  const { get } = page;
  get('answer').value = ' ';
  await get('submit').onclick();
  assert.notEqual(get('confirmation').hidden, false);
  assert.equal(page.message(), 'Wpisz odpowiedź przed wysłaniem.');
  get('answer').value = 'Odpowiedź';
  await get('submit').onclick();
  get('answer').value = 'Odpowiedź i dopisek';
  get('answer').oninput();
  assert.equal(get('confirmation').hidden, true);
  assert.match(page.message(), /^Odpowiedź nie została wysłana/);
  await get('submit').onclick();
  assert.equal(get('confirmation').hidden, false);
  await get('save').onclick();
  assert.equal(get('confirmation').hidden, true);
  assert.equal(page.message(), textDraftSaved);
  assert.deepEqual(page.requests, ['bootstrap', 'inspect', 'start', 'save']);
});
