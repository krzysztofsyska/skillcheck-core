// ROADMAP R0 SC-005be (issue #1107): zapis stanowiska na prawdziwej bazie (natywny PostgreSQL 16/17, pełny łańcuch migracji).
// Prawdziwa akcja savePosition i prawdziwe companyAccess; klient Data API tłumaczy wywołania na SQL pod rolą zalogowanego
// użytkownika, więc uprawnienia i RLS sprawdza baza. Dane wyłącznie fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import * as authReadError from '../lib/auth-read-error.ts';
import * as loginReturn from '../lib/login-return.ts';
import * as positionFields from '../lib/position-fields.ts';
import * as requirementFlags from '../lib/requirement-flags.ts';
import * as writeResult from '../lib/write-result.ts';
import { bootMigrationDatabase, seedSyntheticPolicy } from './helpers/sc19-migration-fixture.mjs';
import { setupRankingDatabase, createRankingHarness, users } from './helpers/screening-ranking-fixture.mjs';

const navigation = createRequire(import.meta.url)('next/navigation');
const READ_ONLY = { error: 'Masz dostęp tylko do odczytu.' };
const GONE = { error: 'Tego stanowiska nie można teraz edytować: nie jest już dostępne. Zmiany nie zostały zapisane.' };
const CHANGED = { error: 'To stanowisko zmieniło się po otwarciu tej strony. Zmiany nie zostały zapisane. Otwórz to stanowisko w nowej karcie, porównaj je z tekstem wpisanym tutaj i w nowej karcie wprowadź swoje poprawki.' };
const typed = { title: 'Analityk danych', description: 'Raporty', tasks: 'Analiza\nRaport', kpis: 'Terminowość', autonomy_level: '4', required_competencies: 'SQL\nPython',
  ...Object.fromEntries(positionFields.behaviorAreas.map(([key]) => [key, 'Wysoki'])) };
const row = { title: 'Analityk danych', description: 'Raporty', tasks: ['Analiza', 'Raport'], kpis: ['Terminowość'], autonomy_level: 4, required_competencies: ['SQL', 'Python'],
  required_behaviors: positionFields.behaviorAreas.map(([, label]) => `${label}: Wysoki`) };

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = name => (Object.hasOwn(mocks, name) ? mocks[name] : req(name));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, absolute);
  return mod.exports;
}

// Tylko select/update z filtrami eq, czyli to, czego używa ta droga. Wiersze jako JSON, jak z API (updated_at co do mikrosekundy).
function client(db, userId, beforeWrite) {
  const from = table => {
    const filters = [], nulls = [], lists = [];
    let fields = '*', change = null, single = false, exact = false;
    const query = {
      select(value) { fields = value; return query; }, update(row) { change = row; return query; },
      eq(key, value) { filters.push([key, value]); return query; }, maybeSingle() { single = true; return query; },
      single() { single = exact = true; return query; },
      // SC-005bd: odczyt aktualnych analiz CV przed zapisem.
      is(key) { nulls.push(key); return query; }, in(key, value) { lists.push([key, value]); return query; }, limit() { return query; },
      then: (ok, no) => execute().then(ok, no),
    };
    async function execute() {
      const values = [], p = value => `$${values.push(value)}`;
      const set = change && Object.entries(change).map(([key, value]) => `${key}=${p(value)}`).join(',');
      const where = [...filters.map(([key, value]) => `${key}=${p(value)}`), ...nulls.map(key => `${key} is null`), ...lists.map(([key, value]) => `${key}=any(${p(value)})`)].join(' and ');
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

test('SC-005be: zapis stanowiska — konflikt, zgubiona odpowiedź, role i inna firma', async t => {
  const env = await bootMigrationDatabase(t);
  const { db } = env;
  const h = await setupRankingDatabase(db, { throughMigration: null });
  await seedSyntheticPolicy(db);
  const own = await h.seed(), foreign = await h.seed(users.otherOwner);
  await h.asUser(users.owner);
  for (const role of ['recruiter', 'viewer']) await h.insert('company_members', { company_id: own.companyId, user_id: users[role], role });

  // Stan wiersza czytany jako administrator, z pominięciem RLS.
  const stored = async id => { await h.asAdmin(); const { rows } = await db.query('select row_to_json(p) as row from public.positions p where id=$1', [id]);
    const { updated_at, ...rest } = rows[0].row; return { data: Object.fromEntries(Object.keys(row).map(key => [key, rest[key]])), updated_at }; };
  const fresh = async () => { await h.asUser(users.owner);
    return (await h.insert('positions', { company_id: own.companyId, title: 'Analityk', tasks: ['Analiza'], kpis: ['Terminowość'], status: 'active' })).id; };
  // Wynik akcji; udany zapis to przekierowanie z nową wersją w adresie.
  async function save(who, id, stamp, data, { companyId = own.companyId, state = {}, beforeWrite, harness = h, connection = db, access } = {}) {
    if (who === 'anon') await harness.asUser(null, 'anon'); else await harness.asUser(users[who]);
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
    const form = new FormData();
    for (const [key, value] of Object.entries(data)) form.set(key, value);
    try { return await actions.savePosition(companyId, { id, updatedAt: stamp }, state, form); }
    catch (error) {
      const url = /^NEXT_REDIRECT;\w+;(\/dashboard\/.*);\d+;$/.exec(error.digest)?.[1];
      if (!url) throw error;
      const { pathname, searchParams } = new URL(url, 'http://localhost');
      assert.equal(pathname, `/dashboard/${companyId}/positions/${id}`);
      return { saved: searchParams.get('saved'), v: searchParams.get('v') };
    }
  }

  for (const who of ['owner', 'recruiter']) await t.test(`${who}: zapis zmienia dane i wersję, a kolejna poprawka idzie od nowej wersji`, async () => {
    const id = await fresh(), before = await stored(id);
    const first = await save(who, id, before.updated_at, typed);
    const after = await stored(id);
    assert.deepEqual(first, { saved: '1', v: after.updated_at });
    assert.notEqual(after.updated_at, before.updated_at);
    assert.deepEqual(after.data, row);
    assert.equal((await save(who, id, first.v, { ...typed, description: '' })).saved, '1');
    assert.deepEqual((await stored(id)).data, { ...row, description: null });
  });

  await t.test('zapis z nieaktualnej strony nie nadpisuje zmiany z innego okna, także przy ponowieniu', async () => {
    const id = await fresh(), before = await stored(id);
    assert.equal((await save('recruiter', id, before.updated_at, typed)).saved, '1');
    const other = await stored(id);
    for (let i = 0; i < 2; i++) assert.deepEqual(await save('owner', id, before.updated_at, { ...typed, tasks: 'Starsze zadanie' }), CHANGED);
    assert.deepEqual(await stored(id), other);
  });

  await t.test('dwa równoczesne zapisy z tej samej wersji: przechodzi jeden, drugi dostaje odmowę', async () => {
    const id = await fresh(), before = await stored(id);
    const second = await env.connect(), h2 = createRankingHarness(second);
    await h.asUser(users.owner);
    await db.query('begin');
    await db.query("update public.positions set title='Pierwsza' where id=$1", [id]);
    await h2.asUser(users.recruiter);
    const pid = (await second.query('select pg_backend_pid() pid')).rows[0].pid;
    const late = save('recruiter', id, before.updated_at, typed, { harness: h2, connection: second });
    const waiting = async () => (await env.admin.query("select wait_event_type='Lock' as waiting from pg_stat_activity where pid=$1", [pid])).rows[0].waiting;
    for (let i = 0; i < 200 && !(await waiting()); i++) await new Promise(done => setTimeout(done, 10));
    assert.equal(await waiting(), true, 'zapis czeka na wcześniejszą transakcję');
    await db.query('commit');
    assert.deepEqual(await late, CHANGED);
    assert.equal((await stored(id)).data.title, 'Pierwsza');
  });

  await t.test('ponowienie po zgubionej odpowiedzi: te same dane to „zapisane”, inne dane to odmowa z przypomnieniem', async () => {
    const id = await fresh(), before = await stored(id);
    const lost = { error: writeResult.unknownPositionEdit, unknown: true };
    assert.equal((await save('recruiter', id, before.updated_at, typed)).saved, '1'); // odpowiedź zginęła, strona ma starą wersję
    const after = await stored(id);
    assert.deepEqual(await save('recruiter', id, before.updated_at, typed, { state: lost }), { saved: '1', v: after.updated_at });
    const edited = await save('recruiter', id, before.updated_at, { ...typed, title: 'Inny' }, { state: lost });
    assert.equal(edited.unknown, true);
    assert.match(edited.error, /^To stanowisko zmieniło się .*Wcześniejsza próba mogła się jednak udać\./);
    assert.deepEqual(await stored(id), after);
  });

  await t.test('oznaczenie wymagania i nowa rekrutacja nie zmieniają wersji stanowiska, więc nie dają fałszywego konfliktu', async () => {
    const id = await fresh(), before = await stored(id);
    await h.asUser(users.owner);
    await db.query("select public.set_position_requirement_flag($1,$2,'task:1','Analiza','required')", [own.companyId, id]);
    await h.insert('recruitments', { company_id: own.companyId, position_id: id, name: 'Nabór', status: 'open' });
    assert.deepEqual(await stored(id), before);
    assert.equal((await save('owner', id, before.updated_at, typed)).saved, '1');
  });

  await t.test('tylko odczyt, inna firma, osoba spoza firmy i niezalogowany niczego nie zmieniają, także z pominięciem kontroli ekranu', async () => {
    const id = await fresh(), before = await stored(id);
    assert.deepEqual(await save('viewer', id, before.updated_at, typed), READ_ONLY);
    for (const who of ['otherOwner', 'outsider']) await assert.rejects(save(who, id, before.updated_at, typed), error => /;404$/.test(error.digest));
    await assert.rejects(save('anon', id, before.updated_at, typed), error => /^NEXT_REDIRECT;\w+;\/login/.test(error.digest));
    // Właściciel innej firmy podstawia cudze stanowisko pod adres swojej firmy.
    assert.deepEqual(await save('otherOwner', id, before.updated_at, typed, { companyId: foreign.companyId }), GONE);
    // Sama baza: bez kontroli w akcji.
    assert.deepEqual(await save('viewer', id, before.updated_at, typed, { access: true }), READ_ONLY);
    for (const who of ['otherOwner', 'outsider']) assert.deepEqual(await save(who, id, before.updated_at, typed, { access: true }), GONE);
    assert.deepEqual(await save('anon', id, before.updated_at, typed, { access: true }), { error: 'Nie udało się zapisać stanowiska. Twoje odpowiedzi pozostały w formularzu.' });
    assert.deepEqual(await stored(id), before);
  });

  await t.test('prawo edycji odebrane po sprawdzeniu dostępu: odmowa, nie „zapisano”', async () => {
    const id = await fresh(), before = await stored(id);
    const result = await save('recruiter', id, before.updated_at, typed, { beforeWrite: async () => {
      await h.asAdmin();
      await db.query("update public.company_members set role='viewer' where company_id=$1 and user_id=$2", [own.companyId, users.recruiter]);
      await h.asUser(users.recruiter);
    } });
    assert.deepEqual(result, READ_ONLY);
    assert.deepEqual(await stored(id), before);
  });
});
