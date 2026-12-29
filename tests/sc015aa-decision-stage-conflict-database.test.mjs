// ROADMAP R2 SC-015aa (issue #1130): decyzja człowieka i przesunięcie kandydata na prawdziwej bazie (natywny PostgreSQL 16/17,
// pełny łańcuch migracji). Prawdziwe akcje i companyAccess; klient Data API tłumaczy wywołania na SQL pod rolą zalogowanego
// użytkownika, więc uprawnienia, RLS i historię sprawdza baza. Dane wyłącznie fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import * as authReadError from '../lib/auth-read-error.ts';
import * as interviewDecision from '../lib/interview-decision.ts';
import * as loginReturn from '../lib/login-return.ts';
import * as writeResult from '../lib/write-result.ts';
import { bootMigrationDatabase, seedSyntheticPolicy } from './helpers/sc19-migration-fixture.mjs';
import { setupRankingDatabase, users } from './helpers/screening-ranking-fixture.mjs';

const navigation = createRequire(import.meta.url)('next/navigation');
const lib = '../../../../../lib/';
const READ_ONLY = { error: 'Masz dostęp tylko do odczytu.' };
const GONE = { error: 'Nie znaleziono zgłoszenia w tej rekrutacji. Nic nie zapisano.' };
const REASON = 'Fikcyjne uzasadnienie decyzji.', OTHER = 'Inne fikcyjne uzasadnienie.';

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

// Tylko to, czego używa ta droga: select z eq, order i limit oraz rpc z nazwanymi parametrami.
function client(db, userId) {
  const attempt = async work => {
    try { return { data: await work(), error: null }; }
    catch (error) { return { data: null, error: { code: error.code, message: error.message } }; }
  };
  return {
    auth: { getUser: async () => ({ data: { user: { id: userId } }, error: null }) },
    rpc: (name, args) => attempt(async () => {
      const keys = Object.keys(args);
      await db.query(`select public.${name}(${keys.map((key, i) => `${key}=>$${i + 1}`).join(',')})`, Object.values(args));
      return null;
    }),
    from: table => {
      const filters = [];
      let fields = '*', tail = '';
      const readRows = async () => {
        const where = filters.map(([key], i) => `${key}=$${i + 1}`).join(' and ');
        const { rows } = await db.query(`select row_to_json(r) as row from (select ${fields} from public.${table} where ${where}${tail}) r`, filters.map(f => f[1]));
        return rows.map(({ row }) => row);
      };
      const query = {
        select(value) { fields = value; return query; }, eq(key, value) { filters.push([key, value]); return query; },
        order(key, { ascending }) { tail += ` order by ${key} ${ascending ? 'asc' : 'desc'}`; return query; },
        limit(count) { tail += ` limit ${count}`; return query; },
        maybeSingle: () => attempt(async () => {
          const rows = await readRows();
          assert.ok(rows.length <= 1);
          return rows[0] ?? null;
        }),
        then(resolve, reject) { return attempt(readRows).then(resolve, reject); },
      };
      return query;
    },
  };
}

test('SC-015aa: decyzja i etap — dwa okna, zgubiona odpowiedź, role i inna firma', async t => {
  const { db } = await bootMigrationDatabase(t);
  const h = await setupRankingDatabase(db, { throughMigration: null });
  await seedSyntheticPolicy(db);
  const own = await h.seed(), foreign = await h.seed(users.otherOwner);
  await h.asUser(users.owner);
  for (const role of ['recruiter', 'viewer']) await h.insert('company_members', { company_id: own.companyId, user_id: users[role], role });
  const stages = [];
  for (const sequence of [901, 902, 903]) stages.push((await h.insert('assessment_stages', { company_id: own.companyId, recruitment_id: own.recruitment.id, name: `Etap ${sequence}`, sequence })).id);
  const applicationId = own.application.id;

  // Stan czytany jako administrator, z pominięciem RLS; `opened` jest takie, jak buduje je strona.
  async function shown() {
    await h.asAdmin();
    const one = async (sql) => (await db.query(sql, [applicationId])).rows;
    const [row] = await one('select current_stage_id, human_decision, human_decision_reason from public.applications where id=$1');
    const stageEvents = await one('select * from public.application_stage_events where application_id=$1 order by created_at desc');
    const decisionEvents = await one('select * from public.application_decision_events where application_id=$1 order by created_at desc');
    return { row, stageEvents, decisionEvents,
      stage: { stageId: row.current_stage_id, eventId: stageEvents[0]?.id ?? null },
      decision: { decision: row.human_decision, reason: row.human_decision_reason, eventId: decisionEvents[0]?.id ?? null } };
  }
  async function act(who, action, opened, values, { state = {}, scope = own, access } = {}) {
    await h.asUser(users[who]);
    const api = client(db, users[who]);
    const companyAccess = access ? async () => ({ client: api, canEdit: true, user: { id: users[who] } }) : load('lib/company-access.ts', {
      'next/navigation': navigation, 'next/headers': { headers: async () => new Headers() },
      './auth-read-error.ts': authReadError, './login-return.ts': loginReturn, './supabase/server': { createClient: async () => api },
    }).companyAccess;
    const actions = load('app/dashboard/[companyId]/recruitments/[recruitmentId]/interview-actions.ts', {
      'next/cache': { revalidatePath() {} }, 'next/navigation': navigation,
      [lib + 'action-access']: load('lib/action-access.ts', { 'next/navigation': navigation }), [lib + 'company-access']: { companyAccess },
      [lib + 'interview-decision']: interviewDecision, [lib + 'step4-database']: { step4Client: value => value }, [lib + 'write-result']: writeResult,
    });
    const form = new FormData();
    for (const [key, value] of Object.entries(values)) form.set(key, value);
    return actions[action](scope.companyId, scope.recruitment.id, applicationId, opened, state, form);
  }
  const move = (who, opened, stageId, options) => act(who, 'moveCandidateStage', opened, { stageId }, options);
  const decide = (who, opened, decision, reason, options) => act(who, 'saveHumanDecision', opened, { decision, reason }, options);

  await t.test('etap: starsze okno nie cofa nowszego przesunięcia, a odświeżone przechodzi', async () => {
    const opened = (await shown()).stage;
    assert.deepEqual(opened, { stageId: null, eventId: null });
    const saved = await move('recruiter', opened, stages[0]);
    const after = await shown();
    assert.deepEqual(saved, { saved: true, savedVersion: after.stage });
    assert.equal(after.stageEvents.length, 1);
    for (const target of [stages[1], '', stages[0]]) assert.match((await move('owner', opened, target)).error, /^Etap kandydata zmienił się po otwarciu tej strony\. Kandydat nie został przesunięty\./);
    assert.deepEqual(await shown(), after);
    const next = await move('owner', after.stage, stages[1]);
    const updated = await shown();
    assert.deepEqual(next, { saved: true, savedVersion: updated.stage });
    assert.equal(updated.row.current_stage_id, stages[1]);
  });

  await t.test('etap: ponowienie po zgubionej odpowiedzi rozpoznaje własny wpis', async () => {
    const opened = (await shown()).stage, lost = { error: writeResult.unknownMove, unknown: true };
    const saved = await move('recruiter', opened, stages[2]); // odpowiedź zginęła
    const after = await shown();
    assert.deepEqual(saved, { saved: true, savedVersion: after.stage });
    assert.deepEqual(await move('recruiter', opened, stages[2], { state: lost }), { saved: true, savedVersion: after.stage });
    assert.match((await move('recruiter', opened, stages[0], { state: lost })).error, /^Po otwarciu tej strony etap kandydata zmieniono z Twojego konta\./);
    assert.match((await move('owner', opened, stages[2])).error, /^Etap kandydata zmienił się/);
    assert.deepEqual(await shown(), after);
  });

  await t.test('decyzja: starsze okno nie zastępuje nowszej, także takiej samej, a odświeżone przechodzi', async () => {
    const opened = (await shown()).decision;
    assert.deepEqual(opened, { decision: null, reason: null, eventId: null });
    const saved = await decide('recruiter', opened, 'on_hold', REASON);
    const first = await shown();
    assert.deepEqual(saved, { saved: true, savedVersion: first.decision });
    assert.match((await decide('owner', opened, 'closed', OTHER)).error, /^Decyzja o tym kandydacie zmieniła się po otwarciu tej strony\. Twoja decyzja nie została zapisana\./);
    assert.deepEqual(await shown(), first);
    // Ta sama decyzja z tym samym tekstem to w bazie nowy wpis, więc okno sprzed niego też dostaje odmowę.
    const next = await decide('recruiter', first.decision, 'on_hold', REASON);
    const again = await shown();
    assert.deepEqual(next, { saved: true, savedVersion: again.decision });
    assert.equal(again.decisionEvents.length, 2);
    assert.match((await decide('owner', first.decision, 'closed', OTHER)).error, /^Decyzja o tym kandydacie zmieniła się/);
    assert.deepEqual(await shown(), again);
    const closed = await decide('owner', again.decision, 'closed', OTHER);
    const updated = await shown();
    assert.deepEqual(closed, { saved: true, savedVersion: updated.decision });
    const [latest] = updated.decisionEvents;
    assert.deepEqual([latest.previous_decision, latest.new_decision, latest.actor_id], ['on_hold', 'closed', users.owner]);
  });

  await t.test('decyzja: ponowienie po zgubionej odpowiedzi nie dopisuje drugiego wpisu', async () => {
    const opened = (await shown()).decision, lost = { error: writeResult.unknownDecision, unknown: true };
    const text = ` ${REASON}\r\nDrugi wiersz.\n `;
    const saved = await decide('recruiter', opened, 'next_stage', text); // odpowiedź zginęła
    const after = await shown();
    assert.deepEqual(saved, { saved: true, savedVersion: after.decision });
    assert.deepEqual(await decide('recruiter', opened, 'next_stage', text, { state: lost }), { saved: true, savedVersion: after.decision });
    const edited = await decide('recruiter', opened, 'next_stage', OTHER, { state: lost });
    assert.equal(edited.unknown, true);
    assert.match(edited.error, /^Po otwarciu tej strony zapisano już decyzję z Twojego konta\. .*Wcześniejsza próba mogła się jednak udać\./);
    assert.deepEqual(await shown(), after);
  });

  await t.test('tylko odczyt, inna firma i osoba spoza firmy niczego nie zmieniają, także z pominięciem kontroli ekranu', async () => {
    const before = await shown();
    for (const send of [(who, options) => move(who, before.stage, stages[0], options), (who, options) => decide(who, before.decision, 'closed', REASON, options)]) {
      assert.deepEqual(await send('viewer'), READ_ONLY);
      for (const who of ['otherOwner', 'outsider']) await assert.rejects(send(who), error => /;404$/.test(error.digest));
      assert.deepEqual(await send('otherOwner', { scope: foreign }), GONE);
      // Sama baza: viewer widzi zgłoszenie, ale funkcja odmawia; obcy nie widzą nawet rekrutacji.
      assert.match((await send('viewer', { access: true })).error, /^(Przesunięcie kandydata nie powiodło się|Nie zapisano decyzji)\./);
      for (const who of ['otherOwner', 'outsider']) assert.deepEqual(await send(who, { access: true }), { error: 'Nie znaleziono rekrutacji w tej firmie.' });
    }
    assert.deepEqual(await shown(), before);
  });
});
