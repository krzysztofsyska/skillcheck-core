'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import { reviewEvidenceRow } from './actions';
import type { ScreeningCriterionResult } from '../../../../../../../../lib/supabase/database.types';
import type { ScreeningRoute, ScreeningFormState } from '../../../../../../../../lib/screening-ui';
import styles from './screening.module.css';

const verdictLabels = {
  supported: 'Potwierdzone',
  partial: 'Częściowo potwierdzone',
  missing: 'Brak informacji',
  contradicted: 'Sprzeczne dane',
} as const;
const humanLabels = {
  unreviewed: 'Niezweryfikowane',
  accepted: 'Zaakceptowane',
  rejected: 'Odrzucone',
  edited: 'Skorygowane',
} as const;

/** Shows who last changed a row without exposing account ids: the viewer or another team member. */
export function authorLabel(updatedBy: string | null, currentUserId?: string) {
  if (!updatedBy) return '—';
  return updatedBy === currentUserId ? 'Ty' : 'Inna osoba z zespołu';
}

/** The saved human decision without the note, to tell whether two revisions of a row differ. */
const decisionOf = (row: ScreeningCriterionResult) => JSON.stringify([row.human_status, row.human_verdict,
  row.human_missing_info, row.human_suggested_question, row.human_evidence]);

function MatrixRow({ criterion, updatedLabel, route, analysisId, documentId, documentVersion, editable, currentUserId }: {
  criterion: ScreeningCriterionResult; updatedLabel?: string; route: ScreeningRoute; analysisId: string;
  documentId: string; documentVersion: number; editable: boolean; currentUserId?: string;
}) {
  const [state, submit, pending] = useActionState<ScreeningFormState, FormData>(
    reviewEvidenceRow.bind(null, route, analysisId, criterion.id), {},
  );
  const humanEdited = criterion.human_status === 'edited';
  const verdict = humanEdited ? criterion.human_verdict ?? criterion.verdict : criterion.verdict;
  const evidence = humanEdited ? criterion.human_evidence ?? criterion.evidence : criterion.evidence;
  const missingInfo = humanEdited ? criterion.human_missing_info ?? criterion.missing_info : criterion.missing_info;
  const question = humanEdited ? criterion.human_suggested_question ?? criterion.suggested_question : criterion.suggested_question;
  // Controlled drafts: a failed validation must not reset what the recruiter typed.
  // The optimistic-lock timestamp belongs to the revision the draft started from, so
  // another recruiter's newer save makes this submit fail instead of overwriting it.
  const fromRow = () => ({
    row: criterion,
    updatedAt: criterion.updated_at ?? '',
    verdict: criterion.human_verdict ?? criterion.verdict ?? 'missing',
    missingInfo: criterion.human_missing_info ?? criterion.missing_info ?? '',
    question: criterion.human_suggested_question ?? criterion.suggested_question ?? '',
    quotes: Array.from({ length: 5 }, (_, i) => evidence[i]?.quote ?? ''),
    note: criterion.human_note ?? '',
  });
  const [draft, setDraft] = useState(fromRow);
  // Only this recruiter's own successful save restarts the draft from the saved row;
  // someone else's later change never replaces what is being typed.
  const refreshAfterSave = useRef(false);
  useEffect(() => { if (state.saved && state.savedNote === undefined) refreshAfterSave.current = true; }, [state]);
  useEffect(() => {
    if (!refreshAfterSave.current) return;
    refreshAfterSave.current = false;
    setDraft(fromRow());
  }, [state, criterion.updated_at]);
  // SC-005bf (#1114): a saved note keeps the typed correction and only moves the lock forward, and only onto
  // this recruiter's own save. The delivered row may already hold someone else's later change: then the old
  // timestamp stays, so the next save is refused instead of overwriting it.
  useEffect(() => {
    if (state.savedNote === undefined || !currentUserId || criterion.updated_by !== currentUserId
      || (criterion.human_note ?? '') !== state.savedNote) return;
    setDraft(current => decisionOf(criterion) === decisionOf(current.row)
      ? { ...current, row: criterion, updatedAt: criterion.updated_at ?? '' } : current);
  }, [state, criterion.updated_at]);
  const unsavedCorrection = draft.verdict !== (draft.row.human_verdict ?? draft.row.verdict ?? 'missing')
    || draft.missingInfo !== (draft.row.human_missing_info ?? draft.row.missing_info ?? '')
    || draft.question !== (draft.row.human_suggested_question ?? draft.row.suggested_question ?? '')
    || draft.quotes.some((quote, i) => quote !== ((draft.row.human_evidence ?? draft.row.evidence)[i]?.quote ?? ''));
  const set = (patch: Partial<typeof draft>) => setDraft(current => ({ ...current, ...patch }));
  return <tr>
    <th scope="row"><small>{criterion.criterion_kind} · {criterion.criterion_id}</small><br />{criterion.criterion_text_snapshot}</th>
    <td><strong className={`${styles.badge} ${verdict ? styles[verdict] : ''}`}>{verdict ? verdictLabels[verdict] : 'Analiza starszego typu'}</strong></td>
    <td>{evidence.length ? evidence.map((item, index) =>
      <div key={index}><blockquote>{item.quote}</blockquote>
        <small>Źródło: CV v{documentVersion}, dokument {documentId}, pozycja {item.start}–{item.end} (UTF-16)</small>
      </div>
    ) : 'Nie znaleziono zweryfikowanych cytatów.'}
      {criterion.explanation && <p><small>Wyjaśnienie AI (do weryfikacji): {criterion.explanation}</small></p>}</td>
    <td>{missingInfo || '—'}</td>
    <td>{question || '—'}</td>
    <td><strong>{humanLabels[criterion.human_status]}</strong>{criterion.updated_at &&
      <p><small>Aktualizacja: {updatedLabel}<br />
        Autor: {authorLabel(criterion.updated_by, currentUserId)}</small></p>}{criterion.human_note && <p>{criterion.human_note}</p>}</td>
    {/* React resets a form after every action, also a refused one, and the controlled select then shows
        its first option while the state keeps the choice. Every field here is controlled: never reset. */}
    <td>{editable && <form action={submit} onReset={event => event.preventDefault()} className={styles.matrixForm}>
      <input type="hidden" name="updatedAt" value={draft.updatedAt} />
      <label>Werdykt po edycji<select name="verdict" value={draft.verdict} onChange={e => set({ verdict: e.target.value as typeof draft.verdict })}>
        {Object.entries(verdictLabels).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>Czego brakuje<textarea name="missingInfo" maxLength={4000} rows={2} value={draft.missingInfo} onChange={e => set({ missingInfo: e.target.value })} /></label>
      <label>Pytanie do rozmowy<textarea name="question" maxLength={4000} rows={2} value={draft.question} onChange={e => set({ question: e.target.value })} /></label>
      {Array.from({ length: 5 }, (_, i) => <label key={i}>Cytat {i + 1} (dokładnie z zatwierdzonego CV)<textarea name="quote" maxLength={2000} rows={2}
        value={draft.quotes[i]} onChange={e => set({ quotes: draft.quotes.map((q, j) => j === i ? e.target.value : q) })} /></label>)}
      <label>Notatka człowieka<textarea name="note" maxLength={10000} rows={2} value={draft.note} onChange={e => set({ note: e.target.value })} /></label>
      <div className={styles.rowActions}>
        {/* The RPC clears saved corrections on "accepted"; an edited row is already reviewed. */}
        {!humanEdited && <button name="intent" value="accepted" disabled={pending}>Akceptuj</button>}
        <button name="intent" value="rejected" disabled={pending}>Odrzuć</button>
        <button name="intent" value="edited" disabled={pending}>Edytuj</button>
        <button name="intent" value="note" disabled={pending}>Zapisz notatkę</button>
      </div>
      {state.error && <p role="alert">{state.error}</p>}
      {state.message && <p role="status">{state.message}{state.savedNote !== undefined && unsavedCorrection
        && ' Korekta wpisana w formularzu nie jest jeszcze zapisana.'}</p>}
    </form>}</td>
  </tr>;
}

/** updatedLabels: the time of the last human change per row id, already formatted on the server (lib/polish-date-time). */
export function EvidenceMatrix({ criteria, updatedLabels = {}, route, analysisId, documentId, documentVersion, editable, currentUserId }: {
  criteria: ScreeningCriterionResult[]; updatedLabels?: Record<string, string>; route: ScreeningRoute; analysisId: string;
  documentId: string; documentVersion: number; editable: boolean; currentUserId?: string;
}) {
  return <section aria-label="Macierz dowodów">
    <h2>Macierz wymagań i dowodów</h2>
    <p className="notice">Analiza AI jest zestawieniem informacji z CV, a nie oceną kandydata.
      Każdy wiersz i cytat wymaga weryfikacji przez człowieka.</p>
    <div className={styles.matrixOverflow}><table className={styles.matrix}>
      <thead><tr>
        <th scope="col">Wymaganie</th><th scope="col">Werdykt</th><th scope="col">Cytaty i źródła</th>
        <th scope="col">Brakujące informacje</th><th scope="col">Pytanie</th>
        <th scope="col">Status człowieka</th><th scope="col">Weryfikacja i korekta</th>
      </tr></thead>
      <tbody>{criteria.length ? criteria.map(row => <MatrixRow key={row.id} criterion={row} updatedLabel={updatedLabels[row.id]}
        route={route} analysisId={analysisId} documentId={documentId} documentVersion={documentVersion}
        editable={editable} currentUserId={currentUserId} />) : <tr><td colSpan={7}>Brak wyników dla wymagań.</td></tr>}</tbody>
    </table></div>
  </section>;
}
