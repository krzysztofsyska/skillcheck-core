// R3 SC-016h: CHARACTERIZATION test (offline audit, docs/checks/sc016h-exercise-package-gates-2026-12-18.md).
//
// Question: are the recruiter's exercise definitions and observations (server actions
// exercise-actions.ts, exercise-observation-actions.ts and the RPCs save_exercise_definition,
// save_exercise_observations) gated by a paid package? It records what the code does TODAY and
// changes no behaviour. If the owner decides these functions belong to a paid package, the
// assertions marked OPEN-DECISION flip together with the follow-up fix.
//
// Offline only: reads source text, no network, no database, no secrets.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const src = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const R = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/';
const MIGRATIONS = readdirSync(new URL('../supabase/migrations/', import.meta.url)).filter(f => f.endsWith('.sql')).sort();

// Body of the LAST migration that defines `public.<name>(` (create or create or replace).
function latestFunctionBody(name) {
  const re = new RegExp(`create (?:or replace )?function public\\.${name}\\s*\\(`, 'i');
  let found = null;
  for (const file of MIGRATIONS) {
    const text = readFileSync(new URL(`../supabase/migrations/${file}`, import.meta.url), 'utf8');
    const m = re.exec(text);
    if (!m) continue;
    const rest = text.slice(m.index);
    const end = rest.search(/\n\$\$;/);
    assert.ok(end > 0, `${file}: function end not found`);
    found = { file, body: rest.slice(0, end) };
  }
  assert.ok(found, `${name} not defined in any migration`);
  return found;
}

const PACKAGE_WORDS = /entitlements|PT402|package:|paidPackage|assessmentCenterPreviewEnabled|competencyReportEnabled|COMPETENCY_CANDIDATE_PREVIEW|AC_PAIRED_SHEETS_PREVIEW|VERCEL_ENV|SC19_LIVE_EXTENDED/;

test('SC-016h: the two server actions have no environment, live-sales or package gate (OPEN-DECISION)', () => {
  for (const file of ['exercise-actions.ts', 'exercise-observation-actions.ts']) {
    const text = src(R + file);
    assert.doesNotMatch(text, PACKAGE_WORDS, `${file} has no package or environment gate today`);
    assert.doesNotMatch(text, /process\.env/, `${file} reads no environment variable`);
  }
});

test('SC-016h: the actions still authorize by role and tenant (not by package)', () => {
  const def = src(R + 'exercise-actions.ts');
  assert.match(def, /companyAccess\(companyId\)/);
  assert.match(def, /if \(!canEdit\) return afterUnknown\(state, 'Masz dostęp tylko do odczytu\.', check\);/);
  assert.match(def, /\.from\('recruitments'\)\.select\('id'\)\.eq\('company_id', companyId\)/, 'foreign recruitment rejected in app');
  assert.match(def, /rpc\('save_exercise_definition'/);
  const obs = src(R + 'exercise-observation-actions.ts');
  assert.match(obs, /loadBehaviorContext\(route\)/);
  assert.match(obs, /if\(!canEdit\) return afterUnknown\(state,'Masz dostęp tylko do odczytu\.',observationCheck\);/);
  assert.match(obs, /\.eq\('company_id',route\.companyId\)\s*\n?\s*\.eq\('recruitment_id',route\.recruitmentId\)\.eq\('id',definitionId\)/, 'rubric read scoped to company and recruitment');
  assert.match(obs, /rpc\('save_exercise_observations'/);
  assert.match(obs, /code==='42501'\?'Nie masz uprawnień do tej oceny\.'/);
});

test('SC-016h: the RPCs check membership, write access and open workflow, but not a package (OPEN-DECISION)', () => {
  const def = latestFunctionBody('save_exercise_definition');
  const obs = latestFunctionBody('save_exercise_observations');
  for (const { file, body } of [def, obs]) {
    assert.match(body, /private\.has_company_access\(/, `${file}: membership + write access`);
    assert.match(body, /errcode ?= ?'42501'/i, `${file}: 42501 for outsiders`);
    assert.match(body, /errcode ?= ?'55000'/i, `${file}: closed workflow refused`);
    assert.doesNotMatch(body, /entitlements|PT402|sc19_commerce|package/i, `${file}: no package gate in the RPC`);
  }
  assert.equal(def.file, '20261107164219_exercise_ai_revision_workflow.sql');
  assert.equal(obs.file, '20261004000100_exercise_observations.sql');
});

test('SC-016h: positive control — the competency-test gate really is a package gate (PT402) in SQL', () => {
  const sql = readFileSync(new URL('../supabase/migrations/20261127170000_r7_competency_test_package_gate.sql', import.meta.url), 'utf8');
  assert.match(sql, /sc19_commerce\.entitlements/);
  assert.match(sql, /errcode='PT402'/);
  assert.match(sql, /package:WERYFIKACJA/);
  assert.match(sql, /package:ASSESSMENT_CENTER/);
});

test('SC-016h: definition and observation screens are not behind the paid-package helper; only the competency-test section is', () => {
  for (const file of ['exercises/page.tsx', 'exercises/new/page.tsx', 'exercises/[exerciseId]/page.tsx', 'exercise-form.tsx',
    'applications/[applicationId]/exercises/[definitionId]/page.tsx', 'exercise-observation-form.tsx']) {
    assert.doesNotMatch(src(R + file), /paidPackage|resolvePaidPackageScreen|COMPETENCY_CANDIDATE_PREVIEW/, `${file} has no package gate`);
  }
  assert.match(src(R + 'applications/[applicationId]/exercises/page.tsx'), /competencyScreenAccess/, 'competency section keeps its SC-016f gate');
});

test('SC-016h: AI proposals are gated by EXERCISE_AI_ENABLED and a draft limit, not by a package (OPEN-DECISION)', () => {
  for (const file of ['exercise-ai-actions.ts', 'exercise-generation-action.ts', 'exercise-ai-auto-release-action.ts']) {
    const text = src(R + file);
    assert.match(text, /EXERCISE_AI_ENABLED/, `${file}: environment switch`);
    assert.doesNotMatch(text, /entitlements|PT402|paidPackage|package:/, `${file}: no package check`);
  }
  const gen = readFileSync(new URL('../supabase/migrations/20261107171053_exercise_ai_generation.sql', import.meta.url), 'utf8');
  assert.match(gen, /Draft limit reached' using errcode='PT429'/);
});
