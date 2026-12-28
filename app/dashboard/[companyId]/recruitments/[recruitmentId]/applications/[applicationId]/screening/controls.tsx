'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import { unstable_rethrow, useRouter } from 'next/navigation';
import Link from 'next/link';
import { startAnalysis, retryAnalysis, reviewAnalysis, addToShortlist, removeFromShortlist } from './actions';
import { analysisUnknown, checkReview, ratingLabels, reviewLabels, screeningPath, type ScreeningFormState, type ScreeningRoute } from '../../../../../../../../lib/screening-ui';
import { afterUnknown } from '../../../../../../../../lib/write-result';
import type { ShortlistSource } from '../../../../../../../../lib/screening-shortlist';
import type { ScreeningCriterionResult, ScreeningResultReview, ScreeningCriterionReviewOverride } from '../../../../../../../../lib/supabase/database.types';

function Feedback({ state }: { state: ScreeningFormState }) {
  return <>{state.error && <p role="alert">{state.error}</p>}{state.message && <p role="status">{state.message}</p>}</>;
}

export function RefreshStatus({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    let ticks = 0;
    const timer = setInterval(() => { router.refresh(); if (++ticks >= 60) clearInterval(timer); }, 5000);
    return () => clearInterval(timer);
  }, [active, router]);
  return <button type="button" onClick={() => router.refresh()}>Odśwież stan</button>;
}

export function AnalysisControl({ route, requestId, retryId, label, disabled, upgrade = false }: { route: ScreeningRoute; requestId: string; retryId?: string; label: string; disabled: boolean; upgrade?: boolean }) {
  const [state, submit, pending] = useActionState(async (previous: ScreeningFormState, form: FormData): Promise<ScreeningFormState> => {
    try { return await (retryId ? retryAnalysis(route, retryId, previous, form) : startAnalysis(route, previous, form)); }
    // SC-005as: bez odpowiedzi serwera też nie wiadomo, czy analiza ruszyła; wyjątek zastąpiłby stronę ekranem błędu.
    catch (error) { unstable_rethrow(error); return { error: analysisUnknown, unknown: true }; }
  }, {});
  return <form action={submit}>
    <input type="hidden" name="requestId" value={requestId} />
    {upgrade && <input type="hidden" name="upgrade" value="evidence" />}
    <button disabled={disabled || pending}>{pending ? 'Wysyłanie…' : label}</button>
    <Feedback state={state} />
    {state.saved && <Link href={screeningPath(route)}>Otwórz najnowszy stan analizy</Link>}
  </form>;
}

/** Analysis-level reanalysis request for evidence (v2) results; row edits never trigger a rerun. */
export function EvidenceAnalysisReview({ route, analysisId, version, unreviewed }: { route: ScreeningRoute; analysisId: string; version: number; unreviewed: number }) {
  // React clears uncontrolled fields after every form action, including a validation error.
  // Keep what was typed after a failed save; let the reset happen after a successful one.
  const saved = useRef(false);
  const review = reviewAnalysis.bind(null, route, analysisId);
  const [state, submit, pending] = useActionState(async (previous: ScreeningFormState, form: FormData) => {
    const next = await review(previous, form);
    saved.current = !next.error;
    return next;
  }, {});
  return <form action={submit} onReset={event => { if (!saved.current) event.preventDefault(); }}>
    <h2>Przegląd całej analizy</h2>
    <input type="hidden" name="reviewVersion" value={version} />
    <fieldset><legend>Wynik przeglądu</legend>
      <label><input type="radio" name="disposition" value="approved" defaultChecked={unreviewed === 0} disabled={unreviewed > 0} /> Zatwierdzam zestawienie (po sprawdzeniu każdego wiersza)</label>
      <label><input type="radio" name="disposition" value="needs_reanalysis" defaultChecked={unreviewed > 0} /> Zlecam ponowną analizę</label>
    </fieldset>
    {unreviewed > 0 && <p className="notice">Do sprawdzenia zostało wierszy: {unreviewed}. Zatwierdzenie jest możliwe po przeglądzie każdego wiersza.</p>}
    <label>Notatka<textarea name="note" maxLength={10000} rows={2} /></label>
    <label><input type="checkbox" name="confirmed" required /> Sprawdziłem wynik i cytaty</label>
    <button disabled={pending}>{pending ? 'Zapisywanie…' : 'Zapisz przegląd'}</button>
    <Feedback state={state} />
  </form>;
}

export function ReviewControl({ route, analysisId, version, criteria, stale, review, overrides }: { route: ScreeningRoute; analysisId: string; version: number; criteria: ScreeningCriterionResult[]; stale: boolean; review?: ScreeningResultReview; overrides: ScreeningCriterionReviewOverride[] }) {
  const [state, submit, pending] = useActionState(async (previous: ScreeningFormState, form: FormData) => {
    let bytes = 0;
    form.forEach((value, key) => { bytes += new TextEncoder().encode(key + String(value)).length + 256; });
    if (bytes > 750000) return afterUnknown(previous, previous.unknown ? 'Korekty są zbyt obszerne. Skróć cytaty lub uzasadnienia.' : 'Korekty są zbyt obszerne. Skróć cytaty lub uzasadnienia i zapisz ponownie.', checkReview);
    return reviewAnalysis(route, analysisId, previous, form);
  }, {});
  const [selected, setSelected] = useState(() => new Set(overrides.map(o => o.criterion_result_id)));
  const [disposition, setDisposition] = useState<string>(stale ? 'needs_reanalysis' : review?.disposition ?? 'approved');
  const corrections = new Map(overrides.map(o => [o.criterion_result_id, o]));
  const [note, setNote] = useState(review?.review_note ?? '');
  const [drafts, setDrafts] = useState(() => Object.fromEntries(criteria.map(c => {
    const correction = corrections.get(c.id);
    return [c.id, {
      rating: correction?.rating_override ?? c.rating,
      explanation: correction?.explanation_override ?? c.explanation ?? '',
      quotes: Array.from({ length: 5 }, (_, i) => (correction?.evidence_override ?? c.evidence)[i]?.quote ?? ''),
    }];
  })));

  // React resets a form after every action, also a refused one, and a controlled select then shows its first
  // option while the state keeps the choice. Cancel that reset; only the confirmation is cleared, so a
  // human confirms every save again.
  return <form action={submit} onReset={event => {
    event.preventDefault();
    const confirmed = event.currentTarget.elements.namedItem('confirmed') as HTMLInputElement;
    confirmed.checked = false;
  }}>
    <h2>Przegląd przez rekrutera</h2>
    <p>Zatwierdzasz analizę i dowody. Nie jest to decyzja o zatrudnieniu.</p>
    <input type="hidden" name="reviewVersion" value={version} />
    <fieldset disabled={pending}>
      <legend>Sposób zakończenia przeglądu</legend>
      <label>Wybierz działanie <select name="disposition" value={stale ? 'needs_reanalysis' : disposition} onChange={e => setDisposition(e.target.value)}>
        {Object.entries(reviewLabels).map(([value, label]) => <option key={value} value={value} disabled={stale && value !== 'needs_reanalysis'}>{label}</option>)}
      </select></label>
      {!stale && disposition === 'approved_with_changes' && <div>
        <p>Zaznacz kryteria do korekty. Cytaty kopiuj dokładnie z analizowanej wersji CV.</p>
        {criteria.map(c => { const draft = drafts[c.id]; return <fieldset key={c.id}>
          <legend>{c.criterion_text_snapshot}</legend>
          <label><input type="checkbox" name={`change:${c.id}`} checked={selected.has(c.id)} onChange={e => setSelected(previous => { const next = new Set(previous); if (e.target.checked) next.add(c.id); else next.delete(c.id); return next; })} /> Zapisz korektę tego kryterium</label>
          <fieldset disabled={!selected.has(c.id)}><legend>Treść korekty</legend>
          <label>Ocena po korekcie <select name={`rating:${c.id}`} value={draft.rating} onChange={e => { const rating = e.target.value as keyof typeof ratingLabels; setDrafts(previous => ({ ...previous, [c.id]: { ...previous[c.id], rating } })); }}>{Object.entries(ratingLabels).map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          {Array.from({ length: 5 }, (_, i) => <label key={i}>Dokładny cytat {i + 1} <textarea name={`quote:${c.id}:${i}`} maxLength={2000} rows={2} value={draft.quotes[i]} onChange={e => { const quote = e.target.value; setDrafts(previous => ({ ...previous, [c.id]: { ...previous[c.id], quotes: previous[c.id].quotes.map((text, index) => index === i ? quote : text) } })); }} /></label>)}
          <label>Uzasadnienie korekty <textarea name={`explanation:${c.id}`} maxLength={4000} rows={3} value={draft.explanation} onChange={e => { const explanation = e.target.value; setDrafts(previous => ({ ...previous, [c.id]: { ...previous[c.id], explanation } })); }} /></label></fieldset>
        </fieldset>; })}
      </div>}
      <label>Notatka rekrutera <textarea name="note" maxLength={10000} rows={3} value={note} onChange={e => setNote(e.target.value)} /></label>
      <label><input type="checkbox" name="confirmed" required /> Sprawdziłem/am wyniki oraz cytaty w CV.</label>
      <button>Zapisz przegląd</button>
    </fieldset>
    <Feedback state={state} />
  </form>;
}

export function ShortlistAdd({ route, source }: { route: ScreeningRoute; source: ShortlistSource }) {
  const [state, submit, pending] = useActionState(addToShortlist.bind(null, route), {});
  return <form action={submit}>
    <input type="hidden" name="analysisId" value={source.analysisId} />
    <input type="hidden" name="reviewId" value={source.reviewId} />
    <input type="hidden" name="policyVersion" value={source.policyVersion} />
    <button disabled={pending}>{pending ? 'Zapisywanie…' : 'Dodaj do shortlisty'}</button>
    <Feedback state={state} />
  </form>;
}

export function ShortlistRemove({ route, entryId }: { route: ScreeningRoute; entryId: string }) {
  const [state, submit, pending] = useActionState(removeFromShortlist.bind(null, route, entryId), {});
  return <form action={submit}>
    <button disabled={pending}>{pending ? 'Zapisywanie…' : 'Usuń z shortlisty'}</button>
    <Feedback state={state} />
  </form>;
}
