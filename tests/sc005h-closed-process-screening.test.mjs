// SC-005h (issue #757): ekran analizy CV zakończonego procesu nie mówi, że materiał wymaga
// uzupełnienia ani że CV trzeba poprawić. Dane fikcyjne.
// Strona renderowana naprawdę; loader i moduły lib są prawdziwe, a klient to atrapa w kształcie
// PostgREST (jak w tests/sc005g-closed-process-interview.test.mjs). Atrapami są ./controls i ./matrix,
// żeby sprawdzić, co strona im przekazuje.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import { prepareScreening } from '../lib/screening.ts';
import * as closed from '../lib/screening-closed.ts';
import * as screeningFlow from '../lib/screening-flow.ts';
import * as screeningUi from '../lib/screening-ui.ts';
import * as shortlist from '../lib/screening-shortlist.ts';
import * as polishDate from '../lib/polish-date-time.ts';

const id = n => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const route = { companyId: id(1), recruitmentId: id(2), applicationId: id(3) };
const T = '2026-11-04T10:00:00Z';
const CV = 'Dostarczanie przesyłek, terminowość dostaw, prawo jazdy kategorii B.';
const CV_CHANGED = 'Nowe CV: dostarczanie przesyłek i prawo jazdy kategorii B.';
const OLDER = id(8);
const LATEST = id(11);

// Oczekiwane zdania wpisane ręcznie, nie wzięte z implementacji.
const REASON = {
  application: 'Zgłoszenie jest zakończone lub wycofane.',
  recruitment: 'Rekrutacja jest wstrzymana lub zamknięta.',
  position: 'Stanowisko jest zarchiwizowane.',
};
const NO_CV = 'Dodaj CV i zatwierdź jego anonimizację.';
const NO_ANALYSIS = 'Brak analizy CV';
const NEEDS_MATERIAL = 'Materiał wymaga uzupełnienia';
const OLD_STALE = 'To wynik historyczny lub oparty na nieaktualnym materiale. Nie można zatwierdzić go jako aktualnego.';
const CLOSED_STALE = 'Zapisany wynik nie jest pokazywany jako aktualny. Nie można go teraz zatwierdzić.';

const CLOSED_CASES = [
  ['zgłoszenie rejected', { application: 'rejected' }, REASON.application],
  ['zgłoszenie hired', { application: 'hired' }, REASON.application],
  ['zgłoszenie withdrawn', { application: 'withdrawn' }, REASON.application],
  ['rekrutacja paused', { recruitment: 'paused' }, REASON.recruitment],
  ['rekrutacja closed', { recruitment: 'closed' }, REASON.recruitment],
  ['stanowisko archived', { position: 'archived' }, REASON.position],
];
const UNFINISHED = [['pending', 'Oczekuje na analizę'], ['processing', 'Analiza w toku'], ['failed', 'Analiza nie powiodła się'], ['cancelled', 'Analiza anulowana']];

const L = '../../../../../../../../lib/';
const PAGE = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/screening/page.tsx';

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.paths = Module._nodeModulePaths(fileURLToPath(new URL('../', import.meta.url)));
  mod.require = name => (Object.hasOwn(mocks, name) ? mocks[name] : req(name));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, absolute);
  return mod.exports;
}

// Klient w kształcie PostgREST: eq filtruje, select wybiera kolumny, maybeSingle zwraca jeden wiersz.
function loaderClient(data) {
  function query(table) {
    const q = { eqs: [], order: null, limit: Infinity, single: false, columns: '*' };
    return {
      select(columns = '*') { q.columns = columns; return this; },
      eq(key, value) { q.eqs.push([key, value]); return this; },
      order(key, options) { q.order = [key, options?.ascending === false]; return this; },
      limit(value) { q.limit = value; return this; },
      maybeSingle() { q.single = true; return this; },
      then(resolve, reject) {
        return Promise.resolve().then(() => {
          let rows = (data[table] ?? []).filter(r => q.eqs.every(([k, v]) => r[k] === v));
          if (q.order) {
            const [key, descending] = q.order;
            rows = [...rows].sort((a, b) => (typeof a[key] === 'number' && typeof b[key] === 'number'
              ? a[key] - b[key] : String(a[key]).localeCompare(String(b[key]))));
            if (descending) rows.reverse();
          }
          rows = rows.slice(0, q.limit);
          if (q.columns !== '*') rows = rows.map(row => Object.fromEntries(q.columns.split(',').map(key => [key, row[key]])));
          return structuredClone(q.single ? rows[0] ?? null : rows);
        }).then(value => ({ data: value, error: null })).then(resolve, reject);
      },
    };
  }
  return { from: table => query(table), rpc: name => query(name) };
}

// Odcisk liczymy z OTWARTEGO stanu (jak w produkcji, zanim proces się zamknie), potem zmieniamy statusy.
// analysis: 'none' | 'completed' | 'legacy' | 'pending' | 'processing' | 'failed' | 'cancelled'
// cv: 'same' | 'changed' | 'missing'
function scenario({ application = 'in_progress', recruitment = 'open', position = 'active', analysis = 'completed', cv = 'same', older = false } = {}) {
  const data = {
    applications: [{ id: route.applicationId, company_id: route.companyId, recruitment_id: route.recruitmentId,
      candidate_id: id(4), status: 'in_progress', updated_at: T }],
    recruitments: [{ id: route.recruitmentId, company_id: route.companyId, position_id: id(5), name: 'Rekrutacja testowa',
      status: 'open', updated_at: T }],
    positions: [{ id: id(5), company_id: route.companyId, title: 'Kurier', description: null, status: 'active',
      tasks: ['Dostarczanie przesyłek'], kpis: ['Terminowość dostaw'], autonomy_level: null, required_behaviors: [],
      required_competencies: ['Prawo jazdy kategorii B'], updated_at: T }],
    candidate_documents: [{ id: id(6), company_id: route.companyId, candidate_id: id(4), version: 1, status: 'reviewed',
      reviewed_by: id(7), reviewed_at: T, redacted_text: CV }],
    screening_analysis_versions: [],
    screening_criterion_results: [],
    screening_result_reviews: [],
  };
  const fingerprint = prepareScreening({ companyId: route.companyId, application: data.applications[0],
    recruitment: data.recruitments[0], position: data.positions[0], document: data.candidate_documents[0] }).fingerprint;
  data.applications[0].status = application;
  data.recruitments[0].status = recruitment;
  data.positions[0].status = position;
  if (cv === 'changed') data.candidate_documents[0] = { ...data.candidate_documents[0], version: 2, redacted_text: CV_CHANGED };
  if (cv === 'missing') data.candidate_documents = [];
  if (analysis === 'none') return data;

  const finished = analysis === 'completed' || analysis === 'legacy';
  const version = (analysisId, number, status) => ({ id: analysisId, company_id: route.companyId,
    application_id: route.applicationId, recruitment_id: route.recruitmentId, analysis_version: number,
    execution_status: status, input_fingerprint: fingerprint, stale_at: null, candidate_document_version: 1,
    candidate_document_id: id(6), input_cv_text_snapshot: CV, latest_review_version: 1, failure_message: null });
  data.screening_analysis_versions.push(version(OLDER, 1, older || finished ? 'completed' : analysis));
  if (older) data.screening_analysis_versions.push(version(LATEST, 2, 'completed'));
  if (!finished) return data;
  data.screening_criterion_results = [{ id: id(9), analysis_id: OLDER, company_id: route.companyId,
    criterion_id: 'competency:1', criterion_kind: 'competency', criterion_order: 1,
    criterion_text_snapshot: 'Prawo jazdy kategorii B', rating: 'insufficient_data', explanation: 'Opis.',
    verdict: analysis === 'legacy' ? null : 'missing', evidence: [], human_status: 'unreviewed', updated_at: null }];
  data.screening_result_reviews = [{ id: id(10), analysis_id: OLDER, company_id: route.companyId, review_version: 1,
    disposition: 'approved', review_note: null }];
  return data;
}

const CONTROLS = ['AnalysisControl', 'EvidenceAnalysisReview', 'RefreshStatus', 'ReviewControl', 'ShortlistAdd', 'ShortlistRemove'];

// Zwraca HTML i listę kontrolek w kolejności na stronie, z kluczem i tym, co decyduje o ich działaniu.
async function renderPage(data, searchParams = {}) {
  const stubs = Object.fromEntries([...CONTROLS, 'EvidenceMatrix'].map(name => [name, () => null]));
  const client = loaderClient(data);
  const mod = load(PAGE, {
    [L + 'company-access']: { companyAccess: async () => ({ client, canEdit: true, user: { id: id(20) } }) },
    [L + 'screening']: { prepareScreening },
    [L + 'screening-flow']: screeningFlow,
    [L + 'screening-dispatch']: { screeningAiUserEnabled: () => true },
    [L + 'screening-ui']: screeningUi,
    [L + 'screening-closed']: closed,
    [L + 'exercise-ai-auto-access']: { exerciseAiAutoAccessEnabled: () => false },
    [L + 'screening-shortlist']: shortlist,
    [L + 'polish-date-time']: polishDate,
    './controls': Object.fromEntries(CONTROLS.map(name => [name, stubs[name]])),
    './matrix': { EvidenceMatrix: stubs.EvidenceMatrix },
    './screening.module.css': { default: {} },
  });
  const element = await mod.default({ params: Promise.resolve({ ...route }), searchParams: Promise.resolve(searchParams) });
  const controls = [];
  (function walk(node) {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object' || !node.props) return;
    const name = Object.keys(stubs).find(key => stubs[key] === node.type);
    if (name === 'EvidenceMatrix') controls.push({ name, editable: node.props.editable });
    else if (name) {
      const { route: passed, requestId, criteria, review, overrides, ...rest } = node.props;
      controls.push({ name, key: node.key, ...rest });
    }
    walk(node.props.children);
  })(element);
  const html = renderToStaticMarkup(element).replace(/<!-- -->/g, '');
  return { html, controls };
}

const countOf = (text, part) => text.split(part).length - 1;
const stateLine = html => /<h2>Stan analizy<\/h2><p role="status">(.*?)<\/p>/.exec(html)?.[1];
const beforeShortlist = html => {
  const at = html.indexOf('<section aria-label="Shortlista">');
  assert.ok(at > 0, 'jest sekcja Shortlista');
  return html.slice(0, at);
};
function assertReasonOnce(html, reason, name) {
  const top = beforeShortlist(html);
  assert.equal(countOf(top, reason), 1, `${name}: powód raz nad shortlistą`);
  assert.equal(countOf(top, `<p role="status" class="notice">${reason}</p>`), 1, `${name}: powód w notice u góry`);
}
const staleNotice = text => `<p class="notice">${text}</p>`;

const analysisControl = (key, extra = {}) => ({ name: 'AnalysisControl', key, retryId: undefined, disabled: true, label: 'Uruchom analizę', ...extra });
const refresh = active => ({ name: 'RefreshStatus', key: null, active });
const evidenceReview = key => ({ name: 'EvidenceAnalysisReview', key, analysisId: OLDER, version: 1, unreviewed: 1 });

for (const [name, change, reason] of CLOSED_CASES) {
  test(`SC-005h: ${name}, bez analizy — „Brak analizy CV”, powód raz`, async () => {
    const { html, controls } = await renderPage(scenario({ ...change, analysis: 'none' }));
    assert.equal(stateLine(html), NO_ANALYSIS);
    assert.ok(!html.includes(NEEDS_MATERIAL), 'nie prosimy o uzupełnienie materiału');
    assert.ok(!html.includes(OLD_STALE));
    assert.ok(!html.includes('Zapisany wynik'), 'nie ma zapisanego wyniku');
    assertReasonOnce(html, reason, name);
    assert.deepStrictEqual(controls, [refresh(false), analysisControl('new:ready')]);
  });

  test(`SC-005h: ${name}, analiza ukończona — zdanie o zapisanym wyniku, powód raz`, async () => {
    const { html, controls } = await renderPage(scenario(change));
    assert.equal(stateLine(html), 'Wynik nieaktualny · wersja 1');
    assert.equal(countOf(html, staleNotice(CLOSED_STALE)), 1);
    assert.ok(!html.includes(OLD_STALE), 'stare zdanie o materiale znika');
    assert.ok(!html.includes(NEEDS_MATERIAL));
    assertReasonOnce(html, reason, name);
    assert.deepStrictEqual(controls, [refresh(false), analysisControl(`${OLDER}:stale`),
      { name: 'EvidenceMatrix', editable: false }, evidenceReview(`${OLDER}:1`)]);
  });

  test(`SC-005h: ${name}, analiza niedokończona — prawdziwy status, bez zdania o wyniku`, async () => {
    for (const [status, label] of UNFINISHED) {
      const { html, controls } = await renderPage(scenario({ ...change, analysis: status }));
      assert.equal(stateLine(html), `${label} · wersja 1`, status);
      assert.ok(!html.includes(OLD_STALE), `${status}: brak starego zdania`);
      assert.ok(!html.includes('Zapisany wynik'), `${status}: nie twierdzimy, że jest wynik`);
      assert.ok(!html.includes(NEEDS_MATERIAL), status);
      assert.ok(!html.includes('<p role="alert">Nie udało się ukończyć analizy.'), status);
      assertReasonOnce(html, reason, `${name} ${status}`);
      assert.deepStrictEqual(controls, [refresh(false), analysisControl(`${OLDER}:stale`)], status);
    }
  });
}

test('SC-005h: starszy typ analizy w zakończonym procesie — to samo zdanie, formularz przeglądu bez zmian', async () => {
  const { html, controls } = await renderPage(scenario({ recruitment: 'closed', analysis: 'legacy' }));
  assert.equal(countOf(html, staleNotice(CLOSED_STALE)), 1);
  assert.deepStrictEqual(controls, [refresh(false), analysisControl(`${OLDER}:stale`),
    { name: 'ReviewControl', key: `${OLDER}:1:true`, analysisId: OLDER, version: 1, stale: true }]);
});

test('SC-005h: starsza wersja z historii w zakończonym procesie zachowuje dzisiejszy tekst', async () => {
  for (const [name, change, reason] of CLOSED_CASES) {
    const { html, controls } = await renderPage(scenario({ ...change, older: true }), { analysis: OLDER });
    assert.equal(stateLine(html), 'Wynik nieaktualny · wersja 1', name);
    assert.equal(countOf(html, staleNotice(OLD_STALE)), 1, name);
    assert.ok(!html.includes('Zapisany wynik'), name);
    assertReasonOnce(html, reason, name);
    assert.deepStrictEqual(controls, [refresh(false), { name: 'EvidenceMatrix', editable: false }], name);
  }
});

test('SC-005h: najnowsza wersja wybrana z historii w zakończonym procesie ma nowe zdanie', async () => {
  const { html } = await renderPage(scenario({ application: 'hired', older: true }), { analysis: LATEST });
  assert.equal(stateLine(html), 'Wynik nieaktualny · wersja 2');
  assert.equal(countOf(html, staleNotice(CLOSED_STALE)), 1);
  assert.ok(!html.includes(OLD_STALE));
});

test('SC-005h: otwarty proces z aktualną analizą bez zmian', async () => {
  for (const change of [{ application: 'new', recruitment: 'draft', position: 'draft' }, {}]) {
    const { html, controls } = await renderPage(scenario(change));
    assert.equal(stateLine(html), 'Analiza ukończona · wersja 1');
    assert.ok(!html.includes(OLD_STALE));
    assert.ok(!html.includes('Zapisany wynik'));
    assert.deepStrictEqual(controls, [refresh(false), analysisControl(`${OLDER}:completed`, { disabled: false, label: 'Sprawdź aktualny wynik' }),
      { name: 'EvidenceMatrix', editable: true }, evidenceReview(`${OLDER}:1`)]);
  }
});

test('SC-005h: otwarty proces ze zmienionym CV bez zmian', async () => {
  for (const analysis of ['completed', 'pending', 'processing', 'failed', 'cancelled']) {
    const { html, controls } = await renderPage(scenario({ cv: 'changed', analysis }));
    assert.equal(stateLine(html), 'Wynik nieaktualny · wersja 1', analysis);
    assert.equal(countOf(html, staleNotice(OLD_STALE)), 1, analysis);
    assert.ok(!html.includes('Zapisany wynik'), analysis);
    assert.deepStrictEqual(controls.slice(0, 2), [refresh(false), analysisControl(`${OLDER}:stale`, { disabled: false })], analysis);
  }
});

test('SC-005h: otwarty proces bez CV bez zmian', async () => {
  const without = await renderPage(scenario({ cv: 'missing', analysis: 'none' }));
  assert.equal(stateLine(without.html), NEEDS_MATERIAL);
  assertReasonOnce(without.html, NO_CV, 'bez CV i bez analizy');
  assert.deepStrictEqual(without.controls, [refresh(false), analysisControl('new:ready')]);

  const completed = await renderPage(scenario({ cv: 'missing' }));
  assert.equal(stateLine(completed.html), 'Wynik nieaktualny · wersja 1');
  assert.equal(countOf(completed.html, staleNotice(OLD_STALE)), 1);
  assert.ok(!completed.html.includes('Zapisany wynik'));
  assertReasonOnce(completed.html, NO_CV, 'bez CV z analizą');
});

test('SC-005h: shortlista w zakończonym procesie zostaje, jak była (powtarza powód przy odmowie dodania)', async () => {
  const data = scenario({ application: 'rejected' });
  data.get_screening_ranking = [{ application_id: route.applicationId, analysis_id: OLDER, review_id: id(10), rank: null,
    rankable: false, eligibility_reason: 'stale', raw_score: null, coverage: null, total_criteria: 1, known_criteria: 0,
    below_count: 0, meets_count: 0, above_count: 0, insufficient_data_count: 1, suggested_shortlist: false,
    ranking_policy_version: 'v1', shortlist_entry_id: null, shortlist_snapshot_current: null }];
  const { html } = await renderPage(data);
  const section = html.slice(beforeShortlist(html).length, html.indexOf('<nav aria-label="Historia analiz">'));
  assert.ok(section.includes(`Nie można teraz dodać tej osoby do shortlisty. ${REASON.application}`));
  assertReasonOnce(html, REASON.application, 'z shortlistą');
});
