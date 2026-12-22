import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import vm from 'node:vm';
import { candidateDocument } from '../lib/competency-candidate-document.ts';
import { polishDateTime } from '../lib/polish-date-time.ts';

test('candidate can open an invitation, start, save and submit one attempt', async () => {
  const nodes = new Map();
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, {});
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
      return { ok: true, json: async () => replies[body.operation] };
    },
  });
  ready();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(get('start').hidden, false);
  await get('begin').onclick();
  assert.equal(get('answer').value, 'Pierwsza hipoteza');
  get('answer').value = 'Odpowiedź';
  await get('save').onclick();
  await get('submit').onclick();
  assert.deepEqual(requests.map(row => row.operation), ['bootstrap','exchange','inspect','start','save','submit']);
  assert.equal(requests[1].token, token);
  assert.equal(requests[4].expectedVersion, 2);
  assert.equal(requests[5].answer.workSample, 'Odpowiedź');
  assert.equal(get('receipt').hidden, false);
  assert.equal(get('answer').value, '');
});


test('uncertain save or submit preserves a selectable copy and never retries the mutation', async () => {
  for (const operation of ['save', 'submit']) {
    const nodes = new Map();
    const get = id => {
      if (!nodes.has(id)) nodes.set(id, {});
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
        return { ok: true, json: async () => values[body.operation] };
      },
    });
    ready();
    await new Promise(resolve => setImmediate(resolve));
    await get('begin').onclick();
    get('answer').value = 'Odpowiedź przygotowana przed awarią.';
    await get(operation).onclick();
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
    if (!nodes.has(id)) nodes.set(id, {});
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
