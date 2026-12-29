// ROADMAP R0 SC-005bg (issue #1125): zapis profilu firmy na prawdziwej bazie (natywny PostgreSQL 16/17, pełny łańcuch migracji).
// Prawdziwy formularz, prawdziwa akcja saveProfile i prawdziwe companyAccess; klient Data API tłumaczy wywołania na SQL pod rolą
// zalogowanego użytkownika, więc uprawnienia i RLS sprawdza baza. Dane wyłącznie fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as React from 'react';
import TestRenderer from 'react-test-renderer';
import ts from 'typescript';
import * as authReadError from '../lib/auth-read-error.ts';
import * as loginReturn from '../lib/login-return.ts';
import * as positionFields from '../lib/position-fields.ts';
import * as requirementFlags from '../lib/requirement-flags.ts';
import * as writeResult from '../lib/write-result.ts';
import { bootMigrationDatabase, seedSyntheticPolicy } from './helpers/sc19-migration-fixture.mjs';
import { setupRankingDatabase, createRankingHarness, users } from './helpers/screening-ranking-fixture.mjs';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { act } = TestRenderer;
const navigation = createRequire(import.meta.url)('next/navigation');
const SAVED = 'Zapisano.';
const READ_ONLY = 'Masz dostęp tylko do odczytu.';
const FAILED = 'Nie udało się zapisać profilu.';
const CHANGED = 'Profil firmy zmienił się po otwarciu tej strony. Zmiany nie zostały zapisane. Otwórz stronę firmy w nowej karcie, porównaj sekcję Profil firmy z tekstem wpisanym tutaj i w nowej karcie wprowadź swoje poprawki.';
const typed = { industry: 'IT', description: 'Opis', work_environment: 'Biuro', company_values: 'Jakość\nSpokój' };
const row = { ...typed, company_values: ['Jakość', 'Spokój'] };

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = name => (Object.hasOwn(mocks, name) ? mocks[name] : req(name));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText, absolute);
  return mod.exports;
}

// Tylko select/update z filtrami eq, czyli to, czego używa ta droga. Wiersze jako JSON, jak z API (updated_at co do mikrosekundy).
function client(db, userId, beforeWrite) {
  const from = table => {
    const filters = [];
    let fields = '*', change = null, single = false, exact = false;
    const query = {
      select(value) { fields = value; return query; }, update(row) { change = row; return query; },
      eq(key, value) { filters.push([key, value]); return query; }, maybeSingle() { single = true; return query; },
      single() { single = exact = true; return query; },
      then: (ok, no) => execute().then(ok, no),
    };
    async function execute() {
      const values = [], p = value => `$${values.push(value)}`;
      const set = change && Object.entries(change).map(([key, value]) => `${key}=${p(value)}`).join(',');
      const where = filters.map(([key, value]) => `${key}=${p(value)}`).join(' and ');
      if (change) await beforeWrite?.();
      try {
        const { rows } = await db.query(change
          ? `with r as (update public.${table} set ${set} where ${where} returning ${fields}) select row_to_json(r) as row from r`
          : `select row_to_json(r) as row from (select ${fields} from public.${table} where ${where}) r`, values);
        const data = rows.map(item => item.row);
        // PostgREST przy prośbie o dokładnie jeden wiersz.
        if (exact && data.length !== 1) return { data: null, error: { code: 'PGRST116', message: 'Cannot coerce the result to a single JSON object' } };
        return { data: single ? data[0] ?? null : data, error: null };
      } catch (error) { return { data: null, error: { code: error.code, message: error.message } }; }
    }
    return query;
  };
  return { from, auth: { getUser: async () => ({ data: { user: userId ? { id: userId } : null }, error: null }) } };
}

test('SC-005bg: zapis profilu firmy — wersja, konflikt, zgubiona odpowiedź, role i inna firma', async t => {
  const env = await bootMigrationDatabase(t);
  const { db } = env;
  const h = await setupRankingDatabase(db, { throughMigration: null });
  await seedSyntheticPolicy(db);
  const second = await env.connect(), h2 = createRankingHarness(second);

  // Konto ma limit jednej firmy, więc każdy scenariusz zaczyna w tej samej firmie od pustego profilu, jak po create_company.
  const { companyId } = await h.seed();
  await h.seed(users.otherOwner);
  await h.asUser(users.owner);
  for (const role of ['recruiter', 'viewer']) await h.insert('company_members', { company_id: companyId, user_id: users[role], role });
  const fresh = async () => {
    await h.asAdmin();
    await db.query('delete from public.company_profiles where company_id=$1', [companyId]);
    await db.query('insert into public.company_profiles(company_id) values($1)', [companyId]);
    return companyId;
  };
  // Stan wiersza czytany jako administrator, z pominięciem RLS. updated_at jako tekst, jak z API.
  const stored = async id => { await h.asAdmin();
    return (await db.query('select row_to_json(p) as row from public.company_profiles p where company_id=$1', [id])).rows[0]?.row; };
  const dataOf = value => Object.fromEntries(Object.keys(row).map(key => [key, value[key]]));

  // Jedno okno przeglądarki: formularz otwarty z danym odczytem profilu. save oddaje tekst z ekranu.
  async function openWindow(who, id, profile, { harness = h, connection = db, access, beforeWrite, lost = 0 } = {}) {
    const api = client(connection, users[who], beforeWrite);
    const companyAccess = access ? async () => ({ client: api, canEdit: true }) : load('lib/company-access.ts', {
      'next/navigation': navigation, 'next/headers': { headers: async () => new Headers() },
      './auth-read-error.ts': authReadError, './login-return.ts': loginReturn, './supabase/server': { createClient: async () => api },
    }).companyAccess;
    const actions = load('app/dashboard/[companyId]/actions.ts', {
      'next/cache': { revalidatePath() {} }, 'next/navigation': navigation,
      '../../../lib/action-access': load('lib/action-access.ts', { 'next/navigation': navigation }),
      '../../../lib/company-access': { companyAccess }, '../../../lib/position-fields': positionFields,
      '../../../lib/requirement-flags': requirementFlags, '../../../lib/write-result': writeResult,
    });
    let thrown, finish;
    const saveProfile = async (...args) => {
      let result;
      try { result = await actions.saveProfile(...args); } catch (error) { thrown = error; return {}; } finally { finish(); }
      if (lost-- > 0) throw new TypeError('fetch failed'); // zapis doszedł, odpowiedź zginęła
      return result;
    };
    const { ProfileForm } = load('app/dashboard/[companyId]/forms.tsx', {
      react: React, 'next/navigation': navigation, './actions': { ...actions, saveProfile },
      '../../components/submit-button': { SubmitButton: () => null },
      '../../../lib/position-fields': positionFields, '../../../lib/write-result': writeResult,
    });
    let view;
    await act(async () => { view = TestRenderer.create(React.createElement(ProfileForm, { companyId: id, profile: profile ?? null })); });
    return { save: async data => {
      await harness.asUser(users[who] ?? null, who === 'anon' ? 'anon' : 'authenticated');
      const field = name => view.root.find(node => typeof node.type === 'string' && node.props.name === name);
      const form = new FormData();
      // Pola nietknięte idą tak, jak pokazuje je formularz.
      for (const name of Object.keys(typed)) form.set(name, data[name] ?? field(name).props.value ?? '');
      thrown = undefined;
      const finished = new Promise(done => { finish = done; }); // act nie czeka sam na odpowiedź prawdziwej bazy
      await act(async () => { React.startTransition(() => view.root.findByType('form').props.action(form)); await finished; });
      if (thrown) throw thrown;
      return view.root.findAll(node => ['alert', 'status'].includes(node.props.role)).map(p => p.children.join('')).join('|');
    } };
  }
  const open = async (who, id, options) => openWindow(who, id, await stored(id), options);

  await t.test('updated_at zmienia się przy każdym zapisie wiersza, także bez zmiany danych i tuż po poprzednim', async () => {
    const id = await fresh();
    await h.asAdmin();
    const { rows } = await db.query("select tgenabled, pg_get_triggerdef(oid) as def from pg_trigger where tgrelid='public.company_profiles'::regclass and not tgisinternal and tgfoid='private.touch_updated_at()'::regprocedure");
    assert.deepEqual(rows, [{ tgenabled: 'O', def: 'CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public.company_profiles FOR EACH ROW EXECUTE FUNCTION private.touch_updated_at()' }]);
    const seen = [(await stored(id)).updated_at];
    const write = async (connection, set) => { seen.push((await connection.query(`with r as (update public.company_profiles set ${set} where company_id=$1 returning updated_at) select row_to_json(r) as row from r`, [id])).rows[0].row.updated_at); };
    // Administrator (z pominięciem RLS) nie może ustawić własnej wersji.
    await write(db, "updated_at='2020-01-01'");
    await h.asUser(users.owner); await h2.asUser(users.recruiter);
    for (const set of ["industry='A'", "description='A'", "website='https://example.test'", "size_band='1-10'", "work_environment='A'", "company_values='{A}'", 'industry=industry']) await write(db, set);
    // Dwa połączenia na zmianę, zapis zaraz po zapisie.
    for (let i = 0; i < 200; i++) await write(i % 2 ? db : second, 'industry=industry');
    assert.equal(new Set(seen).size, seen.length);
    assert.equal(seen.at(-1), (await stored(id)).updated_at);
  });

  await t.test('wersja działa tylko z pełną dokładnością: obiekt Date gubi mikrosekundy i nie trafia w wiersz', async () => {
    const id = await fresh();
    await h.asAdmin();
    let stamp;
    do { await db.query('update public.company_profiles set industry=industry where company_id=$1', [id]); stamp = (await stored(id)).updated_at; } while (!/\.\d{3}\d*[1-9]/.test(stamp));
    const hits = async value => (await db.query('select 1 from public.company_profiles where company_id=$1 and updated_at=$2', [id, value])).rowCount;
    assert.equal(await hits(stamp), 1);
    assert.equal(await hits(new Date(stamp).toISOString()), 0);
  });

  for (const who of ['owner', 'recruiter']) await t.test(`${who}: pierwsze uzupełnienie i kolejna poprawka z tego samego okna przechodzą`, async () => {
    const id = await fresh(), before = await stored(id);
    assert.equal(before.industry, null);
    const w = await open(who, id);
    assert.equal(await w.save(typed), SAVED);
    const first = await stored(id);
    assert.deepEqual(dataOf(first), row);
    assert.notEqual(first.updated_at, before.updated_at);
    assert.equal(await w.save({ ...typed, description: '' }), SAVED);
    assert.deepEqual(dataOf(await stored(id)), { ...row, description: '' });
  });

  await t.test('zapis z nieaktualnego okna nie przywraca starego opisu, także przy ponowieniu', async () => {
    const id = await fresh();
    const a = await open('recruiter', id), b = await open('owner', id);
    assert.equal(await a.save({ description: 'Nowy opis' }), SAVED);
    const other = await stored(id);
    for (let i = 0; i < 2; i++) assert.equal(await b.save({ industry: 'IT' }), CHANGED);
    assert.deepEqual(await stored(id), other);
  });

  await t.test('dwa równoczesne zapisy z tej samej wersji: przechodzi jeden, drugi dostaje odmowę', async () => {
    const id = await fresh();
    const late = await open('recruiter', id, { harness: h2, connection: second });
    const pid = (await second.query('select pg_backend_pid() pid')).rows[0].pid;
    await h.asUser(users.owner);
    await db.query('begin');
    await db.query("update public.company_profiles set industry='Pierwsza' where company_id=$1", [id]);
    const result = late.save(typed);
    const waiting = async () => (await env.admin.query("select wait_event_type='Lock' as waiting from pg_stat_activity where pid=$1", [pid])).rows[0].waiting;
    for (let i = 0; i < 200 && !(await waiting()); i++) await new Promise(done => setTimeout(done, 10));
    const waited = await waiting();
    await db.query('commit');
    assert.equal(await result, CHANGED);
    assert.equal(waited, true, 'zapis czeka na wcześniejszą transakcję');
    assert.equal((await stored(id)).industry, 'Pierwsza');
  });

  await t.test('transakcja zaczęta wcześniej, a zapisana później, też zmienia wersję', async () => {
    const id = await fresh();
    await h2.asUser(users.recruiter);
    await second.query('begin');
    await second.query('select now()');
    const w = await open('owner', id);
    assert.equal(await w.save(typed), SAVED);
    const own = await stored(id);
    await second.query("update public.company_profiles set industry='Późniejsza' where company_id=$1", [id]);
    await second.query('commit');
    const other = await stored(id);
    assert.ok(other.updated_at < own.updated_at, 'znacznik może się cofnąć, więc liczy się równość, nie kolejność');
    assert.equal(await w.save({ ...typed, description: 'Inny' }), CHANGED);
    assert.deepEqual(await stored(id), other);
  });

  await t.test('ponowienie po zgubionej odpowiedzi: te same dane to „Zapisano.”, inne dane to odmowa z przypomnieniem', async () => {
    const id = await fresh();
    const same = await open('recruiter', id, { lost: 1 });
    assert.equal(await same.save(typed), writeResult.unknownProfile.error);
    const after = await stored(id);
    assert.deepEqual(dataOf(after), row);
    assert.equal(await same.save(typed), SAVED);
    assert.deepEqual(await stored(id), after);
    const edited = await open('recruiter', id, { lost: 1 });
    assert.equal(await edited.save({ ...typed, industry: 'Handel' }), writeResult.unknownProfile.error);
    const kept = await stored(id);
    assert.match(await edited.save({ ...typed, industry: 'Inna' }), /^Profil firmy zmienił się .*Wcześniejsza próba mogła się jednak udać\./);
    assert.deepEqual(await stored(id), kept);
  });

  await t.test('strona otwarta bez wiersza profilu: niczego nie tworzy ani nie nadpisuje profilu, który powstał w tym czasie', async () => {
    const id = await fresh();
    await h.asAdmin();
    await db.query('delete from public.company_profiles where company_id=$1', [id]);
    const w = await open('owner', id);
    assert.equal(await w.save(typed), FAILED);
    assert.equal(await stored(id), undefined);
    await db.query("insert into public.company_profiles(company_id,industry) values($1,'Z innego okna')", [id]);
    const other = await stored(id);
    assert.equal(await w.save(typed), CHANGED);
    assert.deepEqual(await stored(id), other);
  });

  await t.test('tylko odczyt, inna firma, osoba spoza firmy i niezalogowany niczego nie zmieniają, także z pominięciem kontroli ekranu', async () => {
    const id = await fresh(), before = await stored(id);
    const attempt = async (who, options) => (await open(who, id, options)).save(typed);
    assert.equal(await attempt('viewer'), READ_ONLY);
    for (const who of ['otherOwner', 'outsider']) await assert.rejects(attempt(who), error => /;404$/.test(error.digest));
    await assert.rejects(attempt('anon'), error => /^NEXT_REDIRECT;\w+;\/login/.test(error.digest));
    // Sama baza: bez kontroli w akcji, ze znaną wersją wiersza.
    assert.equal(await attempt('viewer', { access: true }), READ_ONLY);
    for (const who of ['otherOwner', 'outsider', 'anon']) assert.equal(await attempt(who, { access: true }), FAILED);
    assert.deepEqual(await stored(id), before);
  });

  await t.test('prawo edycji odebrane po sprawdzeniu dostępu: odmowa, nie „zapisano”', async () => {
    const id = await fresh(), before = await stored(id);
    const w = await open('recruiter', id, { beforeWrite: async () => {
      await h.asAdmin();
      await db.query("update public.company_members set role='viewer' where company_id=$1 and user_id=$2", [id, users.recruiter]);
      await h.asUser(users.recruiter);
    } });
    assert.equal(await w.save(typed), READ_ONLY);
    assert.deepEqual(await stored(id), before);
  });
});
