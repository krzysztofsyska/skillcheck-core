// ROADMAP R0 SC-005ay (issue #1081): poprawka danych kandydata na prawdziwej bazie (natywny PostgreSQL 16/17, pełny łańcuch
// migracji). Prawdziwa akcja updateCandidate i prawdziwe companyAccess; klient Data API tłumaczy wywołania na SQL pod rolą
// zalogowanego użytkownika, więc uprawnienia, RLS i strażników usuwania danych sprawdza baza. Dane wyłącznie fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import * as authReadError from '../lib/auth-read-error.ts';
import * as candidateFields from '../lib/candidate-fields.ts';
import * as loginReturn from '../lib/login-return.ts';
import * as screeningClosed from '../lib/screening-closed.ts';
import * as writeResult from '../lib/write-result.ts';
import { bootMigrationDatabase, seedSyntheticPolicy } from './helpers/sc19-migration-fixture.mjs';
import { setupRankingDatabase, createRankingHarness, users } from './helpers/screening-ranking-fixture.mjs';
import { lifecycleHarness } from './helpers/erasure-lifecycle-fixture.mjs';

const navigation = createRequire(import.meta.url)('next/navigation');
const READ_ONLY = { error: 'Masz dostęp tylko do odczytu.' };
const GONE = { error: 'Tego kandydata nie można teraz edytować: trwa usuwanie jego danych albo nie jest już dostępny. Zmiany nie zostały zapisane.' };
const CHANGED = { error: 'Dane tego kandydata zmieniły się po otwarciu tej strony. Zmiany nie zostały zapisane. Odśwież stronę, sprawdź aktualne dane i wprowadź poprawkę jeszcze raz.' };
const anna = { first_name: 'Anna', last_name: 'Testowa', email: 'anna@example.test', phone: '+48 600 100 200' };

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
    const filters = [];
    let fields = '*', change = null, single = false;
    const query = {
      select(value) { fields = value; return query; }, update(row) { change = row; return query; },
      eq(key, value) { filters.push([key, value]); return query; }, maybeSingle() { single = true; return query; },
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
        return { data: single ? data[0] ?? null : data, error: null };
      } catch (error) { return { data: null, error: { code: error.code, message: error.message } }; }
    }
    return query;
  };
  return { from, auth: { getUser: async () => ({ data: { user: userId ? { id: userId } : null }, error: null }) } };
}

test('SC-005ay: poprawka danych kandydata — role, inna firma, nieaktualna karta i usuwanie danych', async t => {
  const env = await bootMigrationDatabase(t);
  const { db } = env;
  const h = await setupRankingDatabase(db, { throughMigration: null });
  await seedSyntheticPolicy(db);
  const l = lifecycleHarness(h);
  const own = await h.seed(), foreign = await h.seed(users.otherOwner);
  await h.asUser(users.owner);
  for (const role of ['recruiter', 'viewer']) await h.insert('company_members', { company_id: own.companyId, user_id: users[role], role });

  // Stan wiersza czytany jako administrator, z pominięciem RLS.
  const stored = async id => { await h.asAdmin(); const { rows } = await db.query('select row_to_json(c) as row from public.candidates c where id=$1', [id]);
    const { first_name, last_name, email, phone, updated_at } = rows[0].row; return { data: { first_name, last_name, email, phone }, updated_at }; };
  const blocked = async pid => {
    const waiting = async () => (await env.admin.query("select wait_event_type='Lock' as waiting from pg_stat_activity where pid=$1", [pid])).rows[0].waiting;
    for (let i = 0; i < 200 && !(await waiting()); i++) await new Promise(done => setTimeout(done, 10));
    assert.equal(await waiting(), true, 'zapis czeka na wcześniejszą transakcję');
  };
  const fresh = async () => (await h.candidate(own)).candidate.id;
  async function save(who, id, stamp, data, { companyId = own.companyId, state = {}, beforeWrite, harness = h, connection = db, access } = {}) {
    if (who === 'anon') await harness.asUser(null, 'anon'); else await harness.asUser(users[who]);
    const api = client(connection, users[who], beforeWrite);
    const companyAccess = access ? async () => ({ client: api, canEdit: true }) : load('lib/company-access.ts', {
      'next/navigation': navigation, 'next/headers': { headers: async () => new Headers() },
      './auth-read-error.ts': authReadError, './login-return.ts': loginReturn, './supabase/server': { createClient: async () => api },
    }).companyAccess;
    const actions = load('app/dashboard/[companyId]/candidates/actions.ts', {
      'next/cache': { revalidatePath() {} }, 'next/navigation': navigation,
      '../../../../lib/action-access': load('lib/action-access.ts', { 'next/navigation': navigation }),
      '../../../../lib/company-access': { companyAccess }, '../../../../lib/candidate-fields': candidateFields,
      '../../../../lib/screening-closed': screeningClosed, '../../../../lib/write-result': writeResult,
    });
    const form = new FormData();
    for (const [key, value] of Object.entries(data)) form.set(key, value ?? '');
    return actions.updateCandidate(companyId, id, stamp, state, form);
  }

  for (const who of ['owner', 'recruiter']) await t.test(`${who}: zapis zmienia dane i wersję, a kolejna poprawka idzie od nowej wersji`, async () => {
    const id = await fresh(), before = await stored(id);
    const first = await save(who, id, before.updated_at, anna);
    const after = await stored(id);
    assert.deepEqual(first, { saved: true, updatedAt: after.updated_at });
    assert.notEqual(after.updated_at, before.updated_at);
    assert.deepEqual(after.data, anna);
    assert.equal((await save(who, id, first.updatedAt, { ...anna, email: '', phone: '' })).saved, true);
    assert.deepEqual((await stored(id)).data, { ...anna, email: null, phone: null });
  });

  await t.test('tylko odczyt, inna firma, osoba spoza firmy i niezalogowany niczego nie zmieniają, także z pominięciem kontroli ekranu', async () => {
    const id = await fresh(), before = await stored(id);
    assert.deepEqual(await save('viewer', id, before.updated_at, anna), READ_ONLY);
    for (const who of ['otherOwner', 'outsider']) await assert.rejects(save(who, id, before.updated_at, anna), error => /;404$/.test(error.digest));
    await assert.rejects(save('anon', id, before.updated_at, anna), error => /^NEXT_REDIRECT/.test(error.digest));
    // Właściciel innej firmy podstawia cudzego kandydata pod adres swojej firmy.
    assert.deepEqual(await save('otherOwner', id, before.updated_at, anna, { companyId: foreign.companyId }), GONE);
    // Sama baza: bez kontroli w akcji.
    assert.deepEqual(await save('viewer', id, before.updated_at, anna, { access: true }), READ_ONLY);
    for (const who of ['otherOwner', 'outsider']) assert.deepEqual(await save(who, id, before.updated_at, anna, { access: true }), GONE);
    assert.deepEqual(await save('anon', id, before.updated_at, anna, { access: true }), { error: 'Nie udało się zapisać zmian. Dane pozostały w formularzu.' });
    assert.deepEqual(await stored(id), before);
  });

  await t.test('zapis z nieaktualnej karty nie nadpisuje zmiany z innego okna', async () => {
    const id = await fresh(), before = await stored(id);
    assert.equal((await save('recruiter', id, before.updated_at, anna)).saved, true);
    const other = await stored(id);
    assert.deepEqual(await save('owner', id, before.updated_at, { ...anna, first_name: 'Ewa', phone: '' }), CHANGED);
    assert.deepEqual(await stored(id), other);
  });

  await t.test('dwa równoczesne zapisy z tej samej wersji: przechodzi jeden, drugi dostaje odmowę', async () => {
    const id = await fresh(), before = await stored(id);
    const second = await env.connect(), h2 = createRankingHarness(second);
    await h.asUser(users.owner);
    await db.query('begin');
    await db.query("update public.candidates set last_name='Pierwsza' where id=$1", [id]);
    await h2.asUser(users.recruiter);
    const pid = (await second.query('select pg_backend_pid() pid')).rows[0].pid;
    const late = save('recruiter', id, before.updated_at, anna, { harness: h2, connection: second });
    await blocked(pid);
    await db.query('commit');
    assert.deepEqual(await late, CHANGED);
    assert.equal((await stored(id)).data.last_name, 'Pierwsza');
  });

  await t.test('ponowienie po zgubionej odpowiedzi: te same dane to „zapisane”, inne dane to odmowa z przypomnieniem', async () => {
    const id = await fresh(), before = await stored(id), data = { ...anna, phone: '' };
    const lost = { error: writeResult.unknownCandidateEdit, unknown: true };
    assert.equal((await save('recruiter', id, before.updated_at, data)).saved, true); // odpowiedź zginęła, karta ma starą wersję
    const after = await stored(id);
    assert.deepEqual(await save('recruiter', id, before.updated_at, data, { state: lost }), { saved: true, updatedAt: after.updated_at });
    const edited = await save('recruiter', id, before.updated_at, { ...data, last_name: 'Inna' }, { state: lost });
    assert.equal(edited.unknown, true);
    assert.match(edited.error, /^Dane tego kandydata zmieniły się .*Wcześniejsza próba mogła się jednak udać\./);
    assert.deepEqual(await stored(id), after);
  });

  await t.test('kandydat wstrzymany do usunięcia: jasna odmowa bez zmiany; po anulowaniu żądania zapis znów działa', async () => {
    // Limit firm na konto: ta firma należy do osoby, która wyżej była spoza obu firm.
    const f = await l.ready({ owner: users.outsider }), id = f.candidate.id, before = await stored(id), companyId = f.companyId;
    const request = await l.freeze(f);
    assert.deepEqual(await save('outsider', id, before.updated_at, anna, { companyId }), GONE);
    assert.deepEqual(await stored(id), before);
    await h.asUser(f.owner);
    await l.cancel(f, request.request_id, request.generation);
    // Wstrzymanie zatwierdzane równocześnie z zapisem: zapis czeka, a potem odmawia strażnik (PT409).
    const second = await env.connect(), h2 = createRankingHarness(second);
    await h2.asUser(f.owner);
    const pid = (await second.query('select pg_backend_pid() pid')).rows[0].pid;
    await h.asUser(f.owner);
    await db.query('begin');
    const again = await l.freeze(f);
    const late = save('outsider', id, before.updated_at, anna, { companyId, harness: h2, connection: second });
    await blocked(pid);
    await db.query('commit');
    assert.deepEqual(await late, GONE);
    assert.deepEqual(await stored(id), before);
    await h.asUser(f.owner);
    await l.cancel(f, again.request_id, again.generation);
    assert.equal((await save('outsider', id, before.updated_at, anna, { companyId })).saved, true);
  });

  await t.test('prawo edycji odebrane po sprawdzeniu dostępu: odmowa, nie „zapisano”', async () => {
    const id = await fresh(), before = await stored(id);
    const result = await save('recruiter', id, before.updated_at, anna, { beforeWrite: async () => {
      await h.asAdmin();
      await db.query("update public.company_members set role='viewer' where company_id=$1 and user_id=$2", [own.companyId, users.recruiter]);
      await h.asUser(users.recruiter);
    } });
    assert.deepEqual(result, READ_ONLY);
    assert.deepEqual(await stored(id), before);
  });
});
