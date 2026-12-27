import test from 'node:test';
import assert from 'node:assert/strict';
import { fallbackGapQuestion } from '../lib/gap-question.ts';
import { evidenceOutputSchema, parseEvidenceOutput } from '../lib/screening-evidence-schema.ts';
const claim = { candidate_document_id: '5c04044b-57c5-4b66-b77d-99b95f117015',
  input_cv_text_snapshot: 'Zarządzał „CRM”  i wdrożeniami.', criteria_snapshot: [{ id: 'task:1' }] };
const valid = { criteria: [{ criterion_id: 'task:1', verdict: 'supported',
  evidence_quotes: ['"CRM" i wdrożeniami'], missing_info: '',
  suggested_question: '', explanation: 'Wskazane w CV' }] };
test('verified evidence keeps raw quote, position and document', () => {
  const finding = parseEvidenceOutput(valid, claim)[0];
  assert.equal(finding.verdict, 'supported');
  assert.equal(finding.evidence[0].quote, '„CRM”  i wdrożeniami');
  assert.equal(finding.evidence[0].document_id, claim.candidate_document_id);
});
test('invented quote is removed and verdict becomes missing', () => {
  const finding = parseEvidenceOutput({ criteria: [{ ...valid.criteria[0], evidence_quotes: ['SAP'] }] }, claim)[0];
  assert.equal(finding.verdict, 'missing');
  assert.deepEqual(finding.evidence, []);
});
test('a claim without any verified quote keeps no model text and gets the neutral question', () => {
  for (const verdict of ['supported', 'partial', 'contradicted']) {
    for (const evidence_quotes of [['SAP'], ['SAP', 'Oracle'], []]) {
      const [finding] = parseEvidenceOutput({ criteria: [{ ...valid.criteria[0], verdict, evidence_quotes,
        missing_info: 'Zakres', suggested_question: 'Jaki zakres?', explanation: 'Zna SAP' }] }, claim);
      assert.deepEqual(finding, { criterion_id: 'task:1', verdict: 'missing', evidence: [],
        missing_info: null, suggested_question: fallbackGapQuestion, explanation: null }, `${verdict} ${evidence_quotes}`);
    }
  }
});
test('one real quote among invented ones keeps the verdict and the explanation', () => {
  for (const verdict of ['supported', 'partial', 'contradicted']) {
    const [finding] = parseEvidenceOutput({ criteria: [{ ...valid.criteria[0], verdict,
      evidence_quotes: ['SAP', '"CRM" i wdrożeniami'], missing_info: ' Zakres ', suggested_question: 'Jaki zakres?' }] }, claim);
    assert.equal(finding.verdict, verdict);
    assert.deepEqual(finding.evidence.map(item => item.quote), ['„CRM”  i wdrożeniami']);
    assert.equal(finding.explanation, 'Wskazane w CV');
    assert.deepEqual([finding.missing_info, finding.suggested_question], ['Zakres', 'Jaki zakres?']);
  }
});
test('a row the model itself marked missing keeps all its text, also when it is empty', () => {
  for (const evidence_quotes of [[], ['SAP'], ['"CRM" i wdrożeniami']]) {
    const [finding] = parseEvidenceOutput({ criteria: [{ ...valid.criteria[0], verdict: 'missing',
      evidence_quotes, explanation: 'CV nie opisuje SAP' }] }, claim);
    assert.equal(finding.verdict, 'missing');
    assert.deepEqual(finding.evidence, []);
    assert.equal(finding.explanation, 'CV nie opisuje SAP');
    assert.deepEqual([finding.missing_info, finding.suggested_question], ['', '']);
    const [asked] = parseEvidenceOutput({ criteria: [{ ...valid.criteria[0], verdict: 'missing',
      evidence_quotes, missing_info: 'Brak SAP', suggested_question: 'Czy zna SAP?' }] }, claim);
    assert.deepEqual([asked.missing_info, asked.suggested_question], ['Brak SAP', 'Czy zna SAP?']);
  }
});
test('Zod rejects overall rating, score, hiring recommendations and nested fields', () => {
  for (const bad of [
    { ...valid, overall_score: 95 }, { ...valid, recommendation: 'hire' },
    { criteria: [{ ...valid.criteria[0], hire_recommendation: 'reject' }] },
    { criteria: [{ ...valid.criteria[0], overall_rating: 5 }] },
  ]) assert.equal(evidenceOutputSchema.safeParse(bad).success, false);
});
test('criterion allowlist forbids unknown IDs', () => {
  assert.throws(() => parseEvidenceOutput({ criteria: [{ ...valid.criteria[0], criterion_id: 'fake' }] }, claim));
});

test('evidence prompt asks for Polish free text and literal quotes', async () => {
  const { evidenceSystemPrompt } = await import('../lib/screening-evidence-schema.ts');
  assert.match(evidenceSystemPrompt, /missing_info, suggested_question and explanation in Polish/);
  assert.match(evidenceSystemPrompt, /Never translate, shorten or alter evidence_quotes/);
});
