// ROADMAP R0 SC-005bd (issue #1109): kiedy zapis stanowiska unieważnia analizy CV — na prawdziwej bazie (natywny PostgreSQL
// 16/17, pełny łańcuch migracji, prawdziwy trigger screening_position_stale). Prawdziwa akcja savePosition; klient Data API
// tłumaczy wywołania na SQL pod rolą zalogowanego użytkownika. Dane wyłącznie fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import * as positionFields from '../lib/position-fields.ts';
import * as requirementFlags from '../lib/requirement-flags.ts';
import * as writeResult from '../lib/write-result.ts';
import { bootMigrationDatabase, seedSyntheticPolicy } from './helpers/sc19-migration-fixture.mjs';
import { setupRankingDatabase, users } from './helpers/screening-ranking-fixture.mjs';

const navigation = createRequire(import.meta.url)('next/navigation');
const levels = Object.fromEntries(positionFields.behaviorAreas.map(([key]) => [key, 'Standardowy']));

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

// Tylko to, czego używa ta droga. Wiersze jako JSON, jak z API (updated_at co do mikrosekundy).
function client(db, userId) {
  const from = table => {
    const filters = [], nulls = [], lists = [];
    let fields = '*', change = null, single = false, exact = false;
    const query = {
      select(value) { fields = value; return query; }, update(row) { change = row; return query; },
      eq(key, value) { filters.push([key, value]); return query; }, maybeSingle() { single = true; return query; },
      single() { single = exact = true; return query; },
      is(key) { nulls.push(key); return query; }, in(key, value) { lists.push([key, value]); return query; }, limit() { return query; },
      then: (ok, no) => execute().then(ok, no),
    };
    async function execute() {
      const values = [], p = value => `$${values.push(value)}`;
      const set = change && Object.entries(change).map(([key, value]) => `${key}=${p(value)}`).join(',');
      const where = [...filters.map(([key, value]) => `${key}=${p(value)}`), ...nulls.map(key => `${key} is null`), ...lists.map(([key, value]) => `${key}=any(${p(value)})`)].join(' and ');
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

test('SC-005bd: zapis bez zmian zostawia analizy CV aktualne, a prawdziwa zmiana je unieważnia dopiero po potwierdzeniu', async t => {
  const { db } = await bootMigrationDatabase(t);
  const h = await setupRankingDatabase(db, { throughMigration: null });
  await seedSyntheticPolicy(db);

  const admin = async (sql, values) => { await h.asAdmin(); return (await db.query(sql, values)).rows; };
  const stamp = async f => (await admin('select row_to_json(p) as row from public.positions p where id=$1', [f.position.id]))[0].row.updated_at;
  const analyses = f => admin('select execution_status, stale_at is not null as stale, stale_reason from public.screening_analysis_versions where position_id=$1', [f.position.id]);
  const DONE = { execution_status: 'completed', stale: false, stale_reason: null };
  // Stanowisko z kompletem pól formularza, zanim powstanie analiza.
  const seed = async owner => {
    const f = await h.seed(owner);
    await admin("insert into private.sc19_balances(company_id,plan,available) values($1,'PRESELEKCJA',12)", [f.companyId]);
    await admin("insert into private.sc19_credit_journal(company_id,reason,delta,reference) values($1,'paid_grant',12,$2)", [f.companyId, `synthetic-${f.companyId}`]);
    await admin("update public.positions set description=E'Raporty\\nDane', autonomy_level=3, required_behaviors=$2 where id=$1",
      [f.position.id, positionFields.behaviorAreas.map(([, label]) => `${label}: Standardowy`)]);
    return f;
  };
  const values = f => ({ ...levels, title: f.position.title, description: 'Raporty\r\nDane', tasks: f.position.tasks.join('\r\n'), kpis: f.position.kpis.join('\r\n'),
    autonomy_level: '3', required_competencies: f.position.required_competencies.join('\r\n') });
  async function save(f, data, user = f.owner) {
    const updatedAt = await stamp(f);
    await h.asUser(user);
    const { savePosition } = load('app/dashboard/[companyId]/actions.ts', {
      'next/cache': { revalidatePath() {} }, 'next/navigation': navigation, '../../../lib/action-access': { accessForSave: access => access },
      '../../../lib/company-access': { companyAccess: async () => ({ client: client(db, user), canEdit: true }) },
      '../../../lib/position-fields': positionFields, '../../../lib/requirement-flags': requirementFlags, '../../../lib/write-result': writeResult,
    });
    const form = new FormData();
    for (const [key, value] of Object.entries({ ...values(f), ...data })) form.set(key, value);
    try { return await savePosition(f.companyId, { id: f.position.id, updatedAt }, {}, form); }
    catch (error) { assert.match(String(error.digest), /^NEXT_REDIRECT;/, error); return 'saved'; }
  }

  const own = await seed(users.owner);
  await h.asUser(users.owner);
  await h.insert('company_members', { company_id: own.companyId, user_id: users.recruiter, role: 'recruiter' });
  // Inna firma ma swoją analizę: nie może wpływać na pytanie ani zostać unieważniona.
  const foreign = await seed(users.otherOwner);
  await h.completedApplication(foreign, Array(5).fill('meets'));

  await t.test('bez analiz zmiana zapisuje się bez pytania', async () => {
    assert.equal(await save(own, { title: 'Bez analiz' }), 'saved');
    assert.equal(await save(own, {}), 'saved');
  });

  await h.completedApplication(own, Array(5).fill('meets'));
  for (const user of [users.owner, users.recruiter]) await t.test('zapis bez zmian: wersja stanowiska i analiza zostają', async () => {
    const before = await stamp(own);
    assert.ok((await save(own, {}, user)).notice);
    assert.equal(await stamp(own), before);
    assert.deepEqual(await analyses(own), [DONE]);
  });

  await t.test('zmiana bez potwierdzenia: odmowa, analiza zostaje aktualna', async () => {
    const before = await stamp(own);
    for (const user of [users.owner, users.recruiter]) assert.ok((await save(own, { title: 'Nowy tytuł' }, user)).confirm);
    assert.equal(await stamp(own), before);
    assert.deepEqual(await analyses(own), [DONE]);
  });

  await t.test('zmiana potwierdzona: analiza nieaktualna, więc następna zmiana już nie pyta; inna firma bez zmian', async () => {
    assert.equal(await save(own, { title: 'Nowy tytuł', confirm: 'yes' }), 'saved');
    assert.deepEqual(await analyses(own), [{ execution_status: 'completed', stale: true, stale_reason: 'position_changed' }]);
    assert.equal(await save(own, { title: 'Jeszcze nowszy' }), 'saved');
    assert.deepEqual(await analyses(foreign), [DONE]);
  });

  await t.test('analiza w toku też wymaga potwierdzenia, bo zmiana ją unieważnia', async () => {
    await h.start(await h.candidate(own, 'w-toku'));
    const running = async () => (await analyses(own)).filter(a => a.stale_reason !== 'position_changed' || a.execution_status !== 'completed');
    assert.ok((await save(own, { kpis: 'Jakość' })).confirm);
    assert.deepEqual((await running()).map(a => a.stale), [false]);
    assert.equal(await save(own, { kpis: 'Jakość', confirm: 'yes' }), 'saved');
    assert.deepEqual((await running()).map(a => a.stale), [true]);
  });
});
