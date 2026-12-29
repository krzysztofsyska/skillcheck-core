// SC-014ag / issue #1090: shortlista na stronie rekrutacji mówi przy każdej osobie, na jakim etapie jest jej test
// kompetencji. Strona i lib/shortlist-test-states.ts (flaga, rola, pakiet, odczyt) działają naprawdę;
// klient bazy, nawigacja i formularze są atrapami. Dane fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const PAGE = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/page.tsx';
const STATES = 'list_recruitment_competency_test_states', PACKAGE = 'sc19_catalog_entitlements';
const uuid = n => `a${n.toString(16).padStart(7, '0')}-1111-4222-8333-444444444444`;
const company = uuid(1), recruitment = uuid(2), position = uuid(3);
// Treść oczekiwana jest wpisana tutaj, a nie brana z kodu.
const LABELS = {
  none: 'nie wydano dostępu',
  issued: 'dostęp wydany, kandydat jeszcze nie zaczął',
  started: 'rozpoczęty, odpowiedzi jeszcze nie wysłano',
  submitted: 'odpowiedzi wysłane, czekają na ocenę',
  assessed: 'oceniony',
  expired: 'termin minął, kandydat nie wysłał odpowiedzi',
  revoked: 'dostęp odwołany',
  closed: 'dostęp teraz nie działa, bo zgłoszenie, rekrutacja lub stanowisko nie są aktywne',
  withdrawn: 'niedostępny, bo kandydat się wycofał',
};
const FAILED = '<p role="alert">Nie udało się wczytać stanu testów kompetencji — odśwież stronę. To nie znaczy, że testów nie ma.</p>';
const UNAVAILABLE = '<p role="status">Stanu testów kompetencji nie można teraz pokazać na tej liście. Sprawdzisz go przy każdej osobie w „Zadania”.</p>';
const SEVERAL = '<p>Gdy osoba ma kilka testów, lista pokazuje jeden stan, najpierw ten, który czeka na ocenę. Wszystkie testy zobaczysz w „Zadania”.</p>';
const people = Object.keys(LABELS).map((state, n) => ({ state, app: uuid(100 + n), candidate: uuid(200 + n), name: `Osoba ${n}` }));
const answer = people.map(p => ({ applicationId: p.app, state: p.state }));
const PREVIEW = { COMPETENCY_CANDIDATE_PREVIEW: 'true', VERCEL_ENV: 'preview' };
const LIVE = { SC19_LIVE_EXTENDED_PACKAGES_ENABLED: 'true', VERCEL_ENV: 'production' };
const FLAGS = ['COMPETENCY_CANDIDATE_PREVIEW', 'VERCEL_ENV', 'SC19_LIVE_EXTENDED_PACKAGES_ENABLED'];

const absolute = fileURLToPath(new URL('../' + PAGE, import.meta.url));
const code = ts.transpileModule(readFileSync(absolute, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
function loadPage(mocks) {
  const mod = new Module(absolute), req = createRequire(absolute);
  mod.filename = absolute;
  mod.paths = Module._nodeModulePaths(fileURLToPath(new URL('../', import.meta.url)));
  mod.require = id => (Object.hasOwn(mocks, id) ? mocks[id] : req(id.includes('/lib/') && !/\.ts$/.test(id) ? id + '.ts' : id));
  mod._compile(code, absolute);
  return mod.exports.default;
}

async function render({ env = PREVIEW, canEdit = true, listed = people, states = { data: answer, error: null }, packages = 'package:WERYFIKACJA' } = {}) {
  const tables = {
    recruitments: [{ id: recruitment, company_id: company, name: 'Analityk danych', position_id: position, status: 'open' }],
    positions: [{ id: position, company_id: company, status: 'active' }],
    applications: people.map(p => ({ id: p.app, company_id: company, recruitment_id: recruitment, candidate_id: p.candidate, status: p.state === 'withdrawn' ? 'withdrawn' : 'new' })),
    candidates: people.map(p => ({ id: p.candidate, company_id: company, first_name: p.name, last_name: 'Próbna' })),
    recruitment_shortlist_entries: listed.map(p => ({ application_id: p.app, company_id: company, recruitment_id: recruitment, removed_at: null })),
    assessment_stages: [{ id: uuid(9), company_id: company, recruitment_id: recruitment, sequence: 1, name: 'Rozmowa próbna', description: null }],
  };
  const calls = [];
  const client = {
    from(name) {
      let rows = tables[name];
      const query = { select: () => query, order: () => query, limit: () => query,
        eq(c, v) { rows = rows.filter(r => r[c] === v); return query; }, is(c, v) { rows = rows.filter(r => r[c] === v); return query; },
        gt(c, v) { rows = rows.filter(r => r[c] > v); return query; }, in(c, v) { rows = rows.filter(r => v.includes(r[c])); return query; },
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then: (ok, bad) => Promise.resolve({ data: rows, error: null }).then(ok, bad) };
      return query;
    },
    async rpc(name, args) {
      if (name === 'get_preselection_groups') return { data: [], error: null };
      calls.push([name, args]);
      if (name === PACKAGE) return packages === null ? { data: null, error: { code: 'XX000', message: 'SEKRET' } }
        : { data: packages ? [{ code: packages, available: 1, used: 0 }] : [], error: null };
      assert.equal(name, STATES);
      if (states instanceof Error) throw states;
      return states;
    },
  };
  const page = loadPage({
    'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
    'next/navigation': { notFound() { throw new Error('notFound'); } },
    '../../../../../lib/company-access': { companyAccess: async () => ({ client, canEdit }) },
    './recruitment-forms': { RecruitmentNameForm: () => null, RecruitmentStatusForm: () => null },
    '../../../../../lib/preselection-currency': { loadCurrentRanking: async () => new Map(), withGroupCurrency: rows => rows,
      withClosedNotice: async (_client, _company, _recruitment, rows) => rows },
    './assessment-forms': { StageForm: () => null, StageControls: () => null },
    './bulk/groups': { PreselectionGroups: () => null },
  });
  const before = FLAGS.map(name => process.env[name]);
  for (const name of FLAGS) { delete process.env[name]; if (env[name]) process.env[name] = env[name]; }
  let html;
  try {
    html = renderToStaticMarkup(await page({ params: Promise.resolve({ companyId: company, recruitmentId: recruitment }) })).replace(/<!-- -->/g, '');
  } finally { FLAGS.forEach((name, i) => { if (before[i] === undefined) delete process.env[name]; else process.env[name] = before[i]; }); }
  const section = html.match(/<h2 id="shortlista">([^<]*)<\/h2>([\s\S]*?)<h2 id="preselekcja">/);
  assert.equal(section[1], `Shortlista (${listed.length})`);
  // Shortlista i reszta strony są zawsze, niezależnie od odczytu testów.
  const rows = [...section[2].matchAll(/<li>([\s\S]*?)<\/li>/g)].map(m => m[1]);
  assert.deepEqual(rows.map(r => r.match(/Osoba \d+/)[0]), listed.map(p => p.name));
  rows.forEach((r, i) => assert.ok(r.includes(`href="/dashboard/${company}/recruitments/${recruitment}/applications/${listed[i].app}/exercises">Zadania</a>`)));
  assert.ok(html.includes('Rozmowa próbna') && !html.includes('SEKRET'));
  return { rows, calls, body: section[2] };
}
const quiet = page => assert.ok(!/[Tt]est\S* kompetencji/.test(page.body) && !page.body.includes('role='), page.body);

test('każda osoba z shortlisty ma jeden stan testu i link do zadań', async () => {
  const page = await render();
  assert.deepEqual(page.rows.map(r => r.split('Zadania</a>')[1]), people.map(p => ` · Test kompetencji: ${LABELS[p.state]}`));
  assert.ok(page.body.includes(SEVERAL) && !page.body.includes('role='));
  assert.deepEqual(page.calls, [[STATES, { target: recruitment }]], 'jeden odczyt dla całej listy');
});

test('stany nie zależą od kolejności, a stan osoby spoza listy nie trafia na stronę', async () => {
  const page = await render({ listed: people.slice(0, 2), states: { data: [...answer].reverse(), error: null } });
  assert.deepEqual(page.rows.map(r => r.split('kompetencji: ')[1]), [LABELS.none, LABELS.issued]);
  assert.ok(!page.body.includes(LABELS.assessed));
});

test('odwołany, przeterminowany i niedziałający dostęp nie brzmi jak czynny', () => {
  for (const state of ['revoked', 'expired', 'closed', 'withdrawn']) assert.doesNotMatch(LABELS[state], /wydany|rozpoczęty|czeka/);
});

test('nieudany odczyt: komunikat zamiast stanów, nigdy „nie wydano dostępu”', async () => {
  const failures = [
    ...['XX000', '57014', 'PT404', 'PT409', '42501', ''].map(c => ({ data: null, error: { code: c, message: 'SEKRET' } })),
    new Error('SEKRET'), { data: null, error: null }, { data: {}, error: null }, { data: [null], error: null },
    { data: [...answer.slice(1), { applicationId: people[0].app, state: 'SEKRET' }], error: null },
    { data: [...answer.slice(1), { applicationId: people[0].app, state: 'toString' }], error: null },
    { data: answer.slice(1), error: null }, { data: [], error: null },
  ];
  for (const states of failures) {
    const page = await render({ states });
    assert.ok(page.body.includes(FAILED), JSON.stringify(states));
    assert.ok(!page.body.includes('Test kompetencji:') && !page.body.includes(LABELS.none) && !page.body.includes(SEVERAL));
  }
});

test('baza sprzed migracji: spokojne zdanie bez prośby o odświeżenie, shortlista działa', async () => {
  for (const c of ['PGRST202', '42883']) for (const env of [PREVIEW, LIVE]) {
    const page = await render({ env, states: { data: null, error: { code: c, message: 'SEKRET' } } });
    assert.ok(page.body.includes(UNAVAILABLE) && !page.body.includes('role="alert"') && !page.body.includes('Test kompetencji:'), c);
  }
});

test('bez włączonego testu, bez prawa edycji i przy pustej shortliście: żadnej wzmianki i żadnego odczytu', async () => {
  for (const options of [{ env: {} }, { env: { VERCEL_ENV: 'production', COMPETENCY_CANDIDATE_PREVIEW: 'true' } },
    { canEdit: false }, { env: LIVE, canEdit: false }, { listed: [] }, { env: LIVE, listed: [] }]) {
    const page = await render(options);
    quiet(page);
    assert.deepEqual(page.calls, []);
  }
});

test('produkcja: stany tylko z opłaconym pakietem; bez pakietu cisza, a nieudane sprawdzenie pakietu to nieudany odczyt', async () => {
  for (const packages of ['package:WERYFIKACJA', 'package:ASSESSMENT_CENTER']) {
    const paid = await render({ env: LIVE, packages });
    assert.ok(paid.rows[0].endsWith(LABELS.none));
    assert.deepEqual(paid.calls.map(([name]) => name), [PACKAGE, STATES]);
  }
  const free = await render({ env: LIVE, packages: '' });
  quiet(free);
  const unknown = await render({ env: LIVE, packages: null });
  assert.ok(unknown.body.includes(FAILED));
  for (const page of [free, unknown]) assert.deepEqual(page.calls.map(([name]) => name), [PACKAGE], 'bez potwierdzonego pakietu nie czytamy stanów');
});

test('link „Zadania” prowadzi do istniejącego ekranu', () => {
  assert.ok(existsSync(fileURLToPath(new URL('../app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/exercises/page.tsx', import.meta.url))));
});
