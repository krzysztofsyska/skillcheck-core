// ROADMAP R0 SC-010l (issue #1101): nazwisko wpisane przy szukaniu rekordów tej samej osoby nie trafia do adresu
// zapytania ani do logu. Akcja, dostęp do firmy i dopasowanie działają naprawdę; prawdziwy klient Supabase z atrapą
// fetch, która zapisuje adresy i stosuje filtry, kolejność i limit wierszy. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';

const uuid = (prefix, n) => `${prefix}${n.toString(16).padStart(7, '0')}-1111-4222-8333-444444444444`;
const company = uuid('a', 1), other = uuid('a', 2), anchor = uuid('0', 1);
const FAILED = { error: 'Nie udało się wczytać listy. Spróbuj ponownie.', candidates: [], next: null };
const DENIED = { error: 'Nie udało się sprawdzić uprawnień.', candidates: [], next: null };
const INVALID = { error: 'Nieprawidłowe wyszukiwanie.', candidates: [], next: null };

const file = fileURLToPath(new URL('../app/dashboard/[companyId]/candidates/[candidateId]/retention/actions.ts', import.meta.url));
function loadActions(companyAccess) {
  const mod = new Module(file);
  const req = createRequire(file);
  mod.filename = file;
  mod.require = name => (name.endsWith('/lib/company-access') ? { companyAccess, companyReadFailed: () => false } : req(name.endsWith('/lib/erasure-preview') ? `${name}.ts` : name));
  mod._compile(ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, file);
  return mod.exports;
}

const person = (n, last_name, company_id = company) => ({ id: uuid('c', n), company_id, first_name: 'Osoba', last_name });
// Jak ILIKE w PostgREST: * i % to dowolny ciąg, _ to jeden znak, \ wyłącza specjalne znaczenie.
const ilike = pattern => new RegExp('^' + pattern.replace(/\\(.)|[%*]|_|[^\\]/gsu, (m, escaped) => (
  m === '%' || m === '*' ? '.*' : m === '_' ? '.' : (escaped ?? m).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))) + '$', 'isu');

function world(rows, { cap = 1000, owner = true, failAt = Infinity } = {}) {
  const state = { requests: [], reads: 0 };
  const all = [{ ...person(0, 'Bieżąca'), id: anchor }, ...rows];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (target, init) => {
      const url = new URL(String(target)), q = url.searchParams;
      state.requests.push({ url, method: init?.method ?? 'GET', body: init?.body ?? null });
      assert.ok(state.requests.length < 100, 'odczyt nie może się zapętlić');
      assert.equal(url.pathname, '/rest/v1/candidates');
      for (const key of q.keys()) assert.ok(['select', 'company_id', 'id', 'order', 'limit', 'last_name'].includes(key), key);
      const listing = q.has('order');
      if (listing && ++state.reads >= failAt) return new Response(JSON.stringify({ code: '57014', message: 'synthetic' }), { status: 500 });
      const id = q.get('id') ?? '';
      const found = all.filter(r => q.get('company_id') === `eq.${r.company_id}`
        && (id.startsWith('eq.') ? r.id === id.slice(3) : r.id > id.replace(/^gt\./, ''))
        && (!q.has('last_name') || ilike(q.get('last_name').replace(/^ilike\./, '')).test(r.last_name)))
        .sort((a, b) => (a.id < b.id ? -1 : 1)).slice(0, Math.min(Number(q.get('limit') ?? cap), cap))
        .map(r => Object.fromEntries(q.get('select').split(',').map(c => [c, r[c]])));
      return new Response(JSON.stringify(found), { status: 200, headers: { 'content-type': 'application/json' } });
    } },
  });
  const actions = loadActions(async () => ({ client, company: { owner_id: 'wlasciciel' }, user: { id: owner ? 'wlasciciel' : 'rekruter' } }));
  state.search = (query, after = null) => actions.searchSubjectCandidates(company, anchor, query, after);
  return state;
}
const surnames = result => result.candidates.map(c => c.last_name);
async function everyPage(state, query) {
  const pages = [];
  for (let after = null; ;) {
    const result = await state.search(query, after);
    assert.equal(result.error, undefined);
    pages.push(result.candidates);
    if (!result.next) return pages;
    after = result.next;
  }
}

test('wpisane nazwisko nie trafia do żadnego adresu ani logu, także po błędzie; filtr firmy jest w każdym odczycie', async t => {
  const logged = ['log', 'info', 'warn', 'error', 'debug'].map(name => t.mock.method(console, name, () => {}));
  const requests = [];
  const rows = Array.from({ length: 60 }, (_, n) => person(n, 'Kowalski'));
  for (const options of [{}, { failAt: 1 }]) {
    const state = world(rows, options);
    const first = await state.search('Kowalski');
    if (first.next) await state.search('Kowalski', first.next);
    requests.push(...state.requests);
  }
  assert.ok(requests.length >= 6);
  for (const { url, method, body } of requests) {
    assert.deepEqual([method, body, url.searchParams.get('company_id')], ['GET', null, `eq.${company}`]);
    assert.doesNotMatch(decodeURIComponent(url.href), /kowal|last_name=/i);
  }
  for (const log of logged) for (const call of log.mock.calls) assert.doesNotMatch(call.arguments.map(String).join(' '), /kowal/i);
});

const people = [person(1, 'Kowalski'), person(2, 'KOWALCZYK'), person(3, 'Nowak-Kowalska'), person(4, 'ŁĄCKA'), person(5, 'Lacka'),
  person(6, 'Żółć'.normalize('NFD')), person(7, 'Kowalski', other)];
for (const [query, expected] of [
  ['kowal', ['Kowalski', 'KOWALCZYK']], [' KOWALSKI ', ['Kowalski']], ['alski', []], ['Nowak-K', ['Nowak-Kowalska']], ['Osoba', []],
  ['łąc', ['ŁĄCKA']], ['Lac', ['Lacka']], ['ŻÓŁ', ['Żółć'.normalize('NFD')]], ['Łą'.normalize('NFD'), ['ŁĄCKA']],
]) test(`początek nazwiska „${query}”`, async () => assert.deepEqual(surnames(await world(people).search(query)), expected));

test('znaki specjalne są zwykłym tekstem', async () => {
  const special = ['%', '_', '*', '\\', ',', '(', ')', '"', '.', '[', '&', '#', '$', '^', '|', '?', '+'];
  const rows = [person(0, 'Zwykłe'), ...special.map((c, i) => person(i + 1, `${c}a${c}b`))];
  for (const c of special) for (const query of [c, `${c}a${c}`]) assert.deepEqual(surnames(await world(rows).search(query)), [`${c}a${c}b`], query);
});

test('duża firma i niski limit wierszy API: strony po 25, bez braków i powtórzeń', async () => {
  const rows = Array.from({ length: 2300 }, (_, n) => person(n, n % 40 ? 'Inna' : 'Szukana'));
  const expected = rows.filter(r => r.last_name === 'Szukana').map(r => r.id);
  for (const cap of [1000, 300]) {
    const pages = await everyPage(world(rows, { cap }), 'szuk');
    assert.deepEqual(pages.map(p => p.length), [25, 25, 8]);
    assert.deepEqual(pages.flat().map(c => c.id), expected);
  }
});

test('odczyt kończy się, gdy strona jest pełna, a dokładnie 25 osób to jedna strona', async () => {
  const state = world(Array.from({ length: 2300 }, (_, n) => person(n, 'Szukana')));
  assert.equal((await state.search('szuk')).candidates.length, 25);
  assert.equal(state.reads, 1);
  assert.equal((await world(Array.from({ length: 25 }, (_, n) => person(n, 'Szukana'))).search('szuk')).next, null);
});

test('błąd w środku odczytu to komunikat o błędzie, a nie krótsza ani pusta lista', async () => {
  const rows = Array.from({ length: 2300 }, (_, n) => person(n, n % 1000 ? 'Inna' : 'Szukana'));
  for (const query of ['szuk', 'nikt']) for (const failAt of [1, 2, 3]) assert.deepEqual(await world(rows, { failAt }).search(query), FAILED);
});

test('puste pole pokazuje wszystkich po 25 i czyta tylko tyle, ile trzeba na stronę', async () => {
  const state = world(Array.from({ length: 60 }, (_, n) => person(n, `Nr${n}`)));
  assert.equal((await state.search('  ')).candidates.length, 25);
  assert.deepEqual([state.reads, state.requests.at(-1).url.searchParams.get('limit')], [1, '26']);
  assert.deepEqual((await everyPage(state, '')).map(p => p.length), [25, 25, 11]);
});

test('osoba niebędąca właścicielem i błędne dane: odmowa bez czytania listy', async () => {
  const recruiter = world(people, { owner: false });
  assert.deepEqual(await recruiter.search('kowal'), DENIED);
  assert.equal(recruiter.requests.length, 0);
  const state = world(people);
  for (const [query, after] of [['a'.repeat(101), null], [12, null], ['kowal', 'zly'], ['kowal', '']]) assert.deepEqual(await state.search(query, after), INVALID);
  assert.equal(state.reads, 0);
});
