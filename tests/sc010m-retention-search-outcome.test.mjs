// ROADMAP R0 SC-010m (issue #1126): po szukaniu rekordów tej samej osoby ekran mówi, czy nikt nie pasuje, czy pasuje
// tylko bieżący rekord, czy są inne rekordy; nie zostawia starej listy po nowym szukaniu ani po błędzie. Formularz
// renderuje się naprawdę (react-test-renderer), akcja szukania jest atrapą sterowaną przez test. Dane fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import React from 'react';
import jsxRuntime from 'react/jsx-runtime';
import TestRenderer from 'react-test-renderer';
import ts from 'typescript';
import * as helpers from '../lib/erasure-preview.ts';
import * as polishDates from '../lib/polish-date-time.ts';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const {act, create} = TestRenderer;
const directory = '../app/dashboard/[companyId]/candidates/[candidateId]/retention/';
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const companyId = uuid(1), candidateId = uuid(2);

function load(name, mocks) {
  const exports = {};
  const code = ts.transpileModule(readFileSync(new URL(directory + name, import.meta.url), 'utf8'), {
    compilerOptions: {module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022},
  }).outputText;
  runInNewContext(code, {exports, process, FormData, URL, crypto: globalThis.crypto, require(id) {
    if (id === '../../../../../../lib/polish-date-time') return polishDates;
    if (id in mocks) return mocks[id];
    if (id === 'react') return React;
    if (id === 'react/jsx-runtime') return jsxRuntime;
    throw new Error('Unexpected form dependency: ' + id);
  }});
  return exports;
}

// Każda odpowiedź szukania to kolejka wywołań sterowana przez test; pusta kolejka to błąd testu.
const calls = [];
const replies = [];
const searchSubjectCandidates = (company, current, query, after) => { 
  calls.push({company, current, query, after});
  assert.ok(replies.length, 'brak zaplanowanej odpowiedzi szukania');
  return replies.shift()(query, after);
};
const forms = load('forms.tsx', {
  './actions': {saveRetentionPolicy() {}, confirmSubject() {}, previewErasure() {}, searchSubjectCandidates},
  '../../../retention/forms': {ErasureAuthorization: () => null},
  'next/navigation': {unstable_rethrow() {}, useRouter: () => ({replace() {}, refresh() {}})},
  '../../../../../../lib/erasure-preview': helpers,
});

const others = [
  {id: uuid(10), first_name: 'Anna', last_name: 'Nowak'},
  {id: uuid(11), first_name: 'Piotr', last_name: 'Nowakowski'},
];
const self = {id: candidateId, first_name: 'Ewa', last_name: 'Nowak'};
const ok = (candidates, next = null) => () => Promise.resolve({candidates, next, error: undefined});
const fail = () => Promise.resolve({error: 'Nie udało się wczytać listy. Spróbuj ponownie.', candidates: [], next: null});

const NOBODY = 'Nie znaleziono kandydata z nazwiskiem zaczynającym się od „Nowak”. Szukanie nie sprawdza imion ani adresów e-mail, więc ta osoba może mieć inny rekord.';
const SELF = 'Do „Nowak” pasuje tylko bieżący rekord. Szukanie nie sprawdza imion ani adresów e-mail, więc ta osoba może mieć inny rekord.';

function mount() {
  let renderer;
  act(() => {
    renderer = create(React.createElement(forms.SubjectForm, {companyId, candidateId, revision: 0, candidates: [], selectedIds: []}));
  });
  return renderer;
}
const strings = node => node == null ? [] : typeof node === 'string' ? [node] : Array.isArray(node) ? node.flatMap(strings) : strings(node.children);
const shown = renderer => strings(renderer.toJSON());
// Nazwisko na liście to kilka tekstów obok siebie, więc szukamy w całym tekście.
const text = renderer => shown(renderer).join('');
const statusTexts = renderer => renderer.root.findAll(n => n.type === 'p' && n.props.role === 'status').map(n => strings(n.props.children).join(''));
const alerts = renderer => renderer.root.findAll(n => n.type === 'p' && n.props.role === 'alert').map(n => strings(n.props.children).join(''));
const button = (renderer, label) => renderer.root.findAllByType('button').find(b => b.props.children === label);

async function search(renderer, query) {
  act(() => renderer.root.findByProps({type: 'search'}).props.onChange({target: {value: query}}));
  await act(async () => { button(renderer, 'Wyszukaj / pierwsza strona').props.onClick(); });
}

test('przed szukaniem nie ma żadnego komunikatu o wyniku', () => {
  const renderer = mount();
  assert.deepEqual(statusTexts(renderer), []);
  assert.deepEqual(alerts(renderer), []);
});

test('nikt nie pasuje: osobny tekst, z zakresem szukania i bez obietnicy, że innych rekordów nie ma', async () => {
  replies.push(ok([]));
  const renderer = mount();
  await search(renderer, 'Nowak');
  assert.deepEqual(statusTexts(renderer), [NOBODY]);
  assert.equal(calls.at(-1).query, 'Nowak');
});

test('tylko bieżący rekord pasuje: inny tekst niż „nikt nie pasuje” i bez listy do wyboru', async () => {
  replies.push(ok([self]));
  const renderer = mount();
  await search(renderer, 'Nowak');
  assert.deepEqual(statusTexts(renderer), [SELF]);
  assert.ok(!shown(renderer).some(t => t.includes('Nie znaleziono')));
});

test('są inne rekordy: nie ma komunikatu o braku, a rekordy są na liście', async () => {
  replies.push(ok([self, ...others]));
  const renderer = mount();
  await search(renderer, 'Nowak');
  assert.deepEqual(statusTexts(renderer), []);
  assert.ok(text(renderer).includes('Anna Nowak'));
  assert.ok(!text(renderer).includes('Ewa Nowak'), 'bieżący rekord nie trafia na listę wyboru');
});

test('pusta fraza: komunikat mówi o wszystkich kandydatach firmy, bez pustego cudzysłowu', async () => {
  replies.push(ok([self]));
  const renderer = mount();
  await search(renderer, '   ');
  assert.deepEqual(statusTexts(renderer), ['W tej firmie nie znaleziono innych rekordów kandydatów.']);
});

const nextPage = renderer => act(async () => { button(renderer, 'Następna strona').props.onClick(); });

test('ostatnia strona tylko z bieżącym rekordem: nie mówi, że to jedyny pasujący rekord', async () => {
  replies.push(ok(others, uuid(11)), ok([self]));
  const renderer = mount();
  await search(renderer, 'Nowak');
  await nextPage(renderer);
  assert.deepEqual(statusTexts(renderer), ['Na tej stronie nie ma innych rekordów. Wcześniejsze strony pokażesz, szukając ponownie.']);
});

test('nieudana następna strona zostawia bieżącą stronę i pozwala ponowić', async () => {
  replies.push(ok(others, uuid(11)), fail);
  const renderer = mount();
  await search(renderer, 'Nowak');
  await nextPage(renderer);
  assert.deepEqual(alerts(renderer), ['Nie udało się wczytać listy. Spróbuj ponownie.']);
  assert.ok(text(renderer).includes('Anna Nowak'));
  assert.ok(button(renderer, 'Następna strona'));
});

test('błąd odczytu: zostaje dotychczasowy komunikat o błędzie, bez „nikt nie pasuje”', async () => {
  replies.push(fail);
  const renderer = mount();
  await search(renderer, 'Nowak');
  assert.deepEqual(alerts(renderer), ['Nie udało się wczytać listy. Spróbuj ponownie.']);
  assert.deepEqual(statusTexts(renderer), []);
});

test('nowe szukanie kasuje stary wynik od razu, a po błędzie nie zostaje ani lista, ani komunikat', async () => {
  replies.push(ok(others));
  const renderer = mount();
  await search(renderer, 'Nowak');
  assert.ok(text(renderer).includes('Anna Nowak'));

  let finish;
  replies.push(() => new Promise(resolve => { finish = resolve; }));
  act(() => renderer.root.findByProps({type: 'search'}).props.onChange({target: {value: 'Kowal'}}));
  let pending;
  act(() => { pending = button(renderer, 'Wyszukaj / pierwsza strona').props.onClick(); });
  assert.ok(!text(renderer).includes('Anna Nowak'), 'w trakcie szukania stara lista nie zostaje');
  assert.deepEqual(statusTexts(renderer), []);
  await act(async () => { finish({candidates: [], next: null, error: undefined}); await pending; });
  assert.deepEqual(statusTexts(renderer), [NOBODY.replace('Nowak', 'Kowal')]);

  replies.push(fail);
  await search(renderer, 'Kowal');
  assert.ok(!shown(renderer).some(t => t.includes('Nie znaleziono')), 'po błędzie stary komunikat nie zostaje');
  assert.deepEqual(statusTexts(renderer), []);
  assert.deepEqual(alerts(renderer), ['Nie udało się wczytać listy. Spróbuj ponownie.']);
});
