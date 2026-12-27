// R1 SC-014b (issue #706): formularz potwierdzenia — bez zaznaczenia nie da się wysłać, a ponowienie
// po błędzie albo utraconej odpowiedzi używa tego samego klucza żądania. Bez bazy i sieci.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import React from 'react';
import jsxRuntime from 'react/jsx-runtime';
import TestRenderer from 'react-test-renderer';
import ts from 'typescript';
import * as withdrawal from '../lib/application-withdrawal.ts';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { act, create } = TestRenderer;
const navigation = createRequire(import.meta.url)('next/navigation');
const route = { companyId: randomUUID(), candidateId: randomUUID(), applicationId: randomUUID() };

function load(recordWithdrawal) {
  const exports = {};
  const source = readFileSync(new URL('../app/dashboard/[companyId]/candidates/[candidateId]/withdrawal/[applicationId]/form.tsx', import.meta.url), 'utf8');
  runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText, {
    exports, FormData, crypto: { randomUUID },
    require(name) {
      if (name === 'react') return React;
      if (name === 'react/jsx-runtime') return jsxRuntime;
      if (name === './actions') return { recordWithdrawal };
      if (name === 'next/navigation') return navigation;
      if (name.endsWith('/lib/application-withdrawal')) return withdrawal;
      throw new Error('Unexpected form dependency: ' + name);
    },
  });
  return exports.WithdrawalForm;
}

test('SC-014b formularz: potwierdzenie, jeden klucz na ponowienia, komunikaty i koniec po zapisie', async t => {
  const sent = [];
  const answers = [
    () => ({ error: withdrawal.withdrawalMessages.busy }),
    () => { throw new Error('utracona odpowiedź'); },
    () => ({ saved: true, message: withdrawal.withdrawalMessages.saved }),
  ];
  const Form = load(async (to, _state, form) => { sent.push([to, Object.fromEntries(form)]); return answers.shift()(); });
  let tree;
  await act(async () => { tree = create(React.createElement(Form, { route })); });
  t.after(() => act(async () => tree.unmount()));
  const find = type => tree.root.findAllByType(type);
  const alert = () => tree.root.findAllByProps({ role: 'alert' }).map(node => node.children.join(''));

  assert.equal(find('button')[0].props.disabled, true, 'bez potwierdzenia przycisk jest wyłączony');
  assert.deepEqual(find('input').map(node => [node.props.type, node.props.name, node.props.required]), [['checkbox', 'confirmation', true]]);
  assert.equal(find('textarea').length, 0);
  await act(async () => find('input')[0].props.onChange({ target: { checked: true } }));
  assert.equal(find('button')[0].props.disabled, false);

  const submit = () => act(async () => {
    const data = new FormData();
    data.set('confirmation', find('input')[0].props.value);
    React.startTransition(() => find('form')[0].props.action(data));
  });
  await submit();
  assert.deepEqual(alert(), [withdrawal.withdrawalMessages.busy]);
  assert.equal(find('input')[0].props.checked, true, 'zaznaczenie zostaje po błędzie');
  await submit();
  assert.deepEqual(alert(), [withdrawal.withdrawalMessages.unknown]);
  await submit();
  assert.equal(find('form').length, 0);
  assert.equal(tree.root.findByProps({ role: 'status' }).children.join(''), withdrawal.withdrawalMessages.saved);

  assert.equal(sent.length, 3);
  for (const [to, fields] of sent) {
    assert.deepEqual(to, route);
    assert.deepEqual(Object.keys(fields).sort(), ['confirmation', 'request_key'], 'nic poza potwierdzeniem i kluczem');
    assert.equal(fields.confirmation, withdrawal.WITHDRAWAL_CONFIRMATION);
  }
  assert.equal(new Set(sent.map(([, fields]) => fields.request_key)).size, 1);
});

test('SC-014b komunikaty błędów są po polsku i nie mówią „nic nie zapisano”, gdy wynik jest nieznany', () => {
  const { withdrawalError, withdrawalMessages } = withdrawal;
  for (const code of ['PT409', '55P03', '40P01']) assert.equal(withdrawalError(code), withdrawalMessages.busy);
  for (const code of ['PT404', '42501']) assert.equal(withdrawalError(code), withdrawalMessages.refused);
  assert.equal(withdrawalError('PGRST202'), withdrawalMessages.unavailable);
  for (const code of [undefined, '', '08006']) assert.equal(withdrawalError(code), withdrawalMessages.unknown);
  // SC-014k: baza odmówiła, bo status jest już końcowy — ten sam komunikat co na ekranie.
  for (const status of ['hired', 'rejected']) assert.equal(withdrawalError('PT412', status), withdrawal.finishedText(status));
  for (const details of [undefined, null, '', 'new']) assert.equal(withdrawalError('PT412', details), withdrawalMessages.refresh);
  assert.doesNotMatch(withdrawalMessages.unknown, /Nic nie zapisano/);
  assert.deepEqual(['new', 'in_progress', 'withdrawn', 'rejected', 'hired'].map(withdrawal.withdrawalStage), ['open', 'open', 'withdrawn', 'finished', 'finished']);
});
