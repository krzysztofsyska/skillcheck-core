'use client';
import { useActionState, useRef, useState } from 'react';
import { behaviorRatings } from '../../../../../lib/behavior-assessment';
import { useUnsavedChangesWarning } from '../../../../../lib/unsaved-changes';
import type { ExerciseDefinition } from '../../../../../lib/exercise-definition';
import type { PairedAssessorActionState } from './paired-assessor-actions';

type Action = (previous: PairedAssessorActionState, form: FormData) => Promise<PairedAssessorActionState>;
export function PairedAssessorAssignmentForm({ action, options }: { action: Action; options: { id: string; label: string }[] }) {
  // React resets the selects after every form action, including a refused one.
  // Keep the chosen people after a failed save; let the reset happen after a successful one.
  const saved = useRef(false);
  const [state, submit, pending] = useActionState(async (previous: PairedAssessorActionState, form: FormData) => {
    const next = await action(previous, form);
    saved.current = !next.error;
    return next;
  }, {});
  return <form action={submit} onReset={event => { if (!saved.current) event.preventDefault(); }}>
    {state.error && <p role="alert">{state.error}</p>}
    <fieldset disabled={pending || state.saved}><legend>Przypisz dwie osoby</legend>
      {['first', 'second'].map((name, i) => <label key={name}>Asesor {i + 1}
        <select name={name} defaultValue={options[i]?.id}>{options.map(({ id, label }) => <option value={id} key={id}>{label}</option>)}</select>
      </label>)}<button>{pending ? 'Zapisywanie…' : 'Przypisz asesorów'}</button>
    </fieldset>
  </form>;
}

export function PairedAssessorForm({ action, definition }: { action: Action; definition: ExerciseDefinition }) {
  const [state, submit, pending] = useActionState(action, {});
  const [rows, setRows] = useState(definition.criteria.map(() => ({ rating: 'insufficient_data', evidence: '', context: '' })));
  const [untouched] = useState(() => JSON.stringify(rows));
  // A refused save or one with an unknown result leaves the typed text unsaved.
  useUnsavedChangesWarning(pending || (!state.saved && JSON.stringify(rows) !== untouched));
  function update(index: number, field: 'rating' | 'evidence' | 'context', value: string) {
    setRows(current => current.map((row, i) => i === index ? { ...row, [field]: value } : row));
  }
  return <form action={submit} onReset={event => event.preventDefault()}>
    {state.error && <p role="alert">{state.error}</p>}
    {state.saved && <p role="status">Arkusz został oddany. Porównanie pojawi się po oddaniu obu arkuszy.</p>}
    {!state.saved && <p>Arkusz nie zapisuje się sam. Dopóki go nie oddasz, odświeżenie lub zamknięcie strony usunie wpisaną treść.</p>}
    <fieldset disabled={pending || state.saved}><legend>Twój niezależny arkusz</legend>
      {definition.criteria.map((criterion, index) => <fieldset key={index}><legend>{criterion.competency}</legend>
        <p>Poniżej wymagań: {criterion.below}</p><p>Zgodnie z wymaganiami: {criterion.meets}</p><p>Powyżej wymagań: {criterion.above}</p>
        <label>Ocena<select name="rating" value={rows[index].rating} onChange={event => update(index, 'rating', event.target.value)}>
          {behaviorRatings.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <label>Dowód<textarea name="evidence" maxLength={4000} minLength={rows[index].rating === 'insufficient_data' ? undefined : 10}
          required={rows[index].rating !== 'insufficient_data'} value={rows[index].evidence} onChange={event => update(index, 'evidence', event.target.value)} /></label>
        <label>Kontekst obserwacji<textarea name="context" maxLength={2000} minLength={rows[index].rating === 'insufficient_data' ? undefined : 5}
          required={rows[index].rating !== 'insufficient_data'} value={rows[index].context} onChange={event => update(index, 'context', event.target.value)} /></label>
      </fieldset>)}<button>{pending ? 'Zapisywanie…' : 'Oddaj swój arkusz'}</button>
    </fieldset>
  </form>;
}
