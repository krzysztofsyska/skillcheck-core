'use client';
import { useActionState, useEffect, useRef, useState } from 'react';
import { unstable_rethrow } from 'next/navigation';
import { SubmitButton } from '../../../../components/submit-button';
import { assessmentStatuses } from '../../../../../lib/assessment-fields';
import { humanDecisions, noteUnknownResult } from '../../../../../lib/interview-decision';
import type { OpenedDecision, OpenedStage, Step4CandidateAssessment } from '../../../../../lib/step4-database';
import { unknownDecision, unknownMove, type EditorState } from '../../../../../lib/write-result';
import { addAssessmentStage, saveAssessmentProgress, type AssessmentProgressState, type AssessmentStageState } from './assessment-actions';
import { autosaveInterviewNote, moveCandidateStage, saveHumanDecision,
  renameRecruitmentStage, reorderRecruitmentStage, removeUnusedRecruitmentStage } from './interview-actions';

function Feedback({ state }: { state: EditorState }) {
  return <>{state.error && <p role="alert">{state.error}</p>}{state.saved && <p role="status">Zapisano.</p>}</>;
}

export function StageForm({ companyId, recruitmentId, nextSequence }: { companyId: string; recruitmentId: string; nextSequence: number }) {
  const [values, setValues] = useState({ name: '', description: '', sequence: String(nextSequence) });
  const [state, action] = useActionState(async (previous: AssessmentStageState, form: FormData) => {
    const result = await addAssessmentStage(companyId, recruitmentId, previous, form);
    if (result.saved) setValues({ name: '', description: '', sequence: String(Number(form.get('sequence')) + 1) });
    return result;
  }, {});
  return <form action={action}><Feedback state={state}/>
    <label>Nazwa etapu<input name="name" required maxLength={200} value={values.name} onChange={e => setValues({ ...values, name: e.target.value })}/></label>
    <label>Kolejność<input name="sequence" type="number" min={1} max={999999} step={1} required value={values.sequence} onChange={e => setValues({ ...values, sequence: e.target.value })}/></label>
    <label>Co sprawdzamy i jak?<textarea name="description" rows={5} maxLength={10000} value={values.description} onChange={e => setValues({ ...values, description: e.target.value })}/></label>
    <SubmitButton>Dodaj etap</SubmitButton>
  </form>;
}

export function StageControls({ companyId, recruitmentId, stageId, name, first, last }: {
  companyId: string; recruitmentId: string; stageId: string; name: string; first: boolean; last: boolean;
}) {
  // React clears uncontrolled fields after every form action, including a validation error.
  // Keep what was typed after a failed save; let the reset happen after a successful one.
  const renameSaved = useRef(false);
  const renameStage = renameRecruitmentStage.bind(null, companyId, recruitmentId, stageId);
  const [renameState, rename] = useActionState(async (previous: EditorState, form: FormData) => {
    const next = await renameStage(previous, form);
    renameSaved.current = !next.error;
    return next;
  }, {});
  const [upState, up] = useActionState(reorderRecruitmentStage.bind(null, companyId, recruitmentId, stageId, -1), {});
  const [downState, down] = useActionState(reorderRecruitmentStage.bind(null, companyId, recruitmentId, stageId, 1), {});
  const [deleteState, remove] = useActionState(removeUnusedRecruitmentStage.bind(null, companyId, recruitmentId, stageId), {});
  return <details><summary>Zmień etap</summary>
    <form action={rename} onReset={event => { if (!renameSaved.current) event.preventDefault(); }}><Feedback state={renameState}/><label>Nowa nazwa etapu
      <input key={name} name="name" defaultValue={name} required maxLength={200}/></label><SubmitButton>Zapisz nazwę</SubmitButton></form>
    <form action={up}><Feedback state={upState}/><button type="submit" disabled={first}>Przesuń wyżej</button></form>
    <form action={down}><Feedback state={downState}/><button type="submit" disabled={last}>Przesuń niżej</button></form>
    <form action={remove} onSubmit={e => { if (!window.confirm('Usunąć wyłącznie nieużywany etap?')) e.preventDefault(); }}>
      <Feedback state={deleteState}/><button type="submit">Usuń nieużywany etap</button>
    </form>
  </details>;
}

// SC-015aa (#1130): the save carries what the page showed when this form started. Another form on the page can
// refresh its data at any time, so `opened` stays frozen, also after a refusal: a retry must not pass over a change
// the user has not compared. Only this form's own successful save moves it on to the refreshed page data.
function useOpenedSave<T extends { eventId: string | null }>(current: T, unknown: string,
  save: (opened: T, previous: EditorState, form: FormData) => Promise<EditorState>, addsEvent: (opened: T, form: FormData) => boolean) {
  const [opened, setOpened] = useState(current);
  // React resets the fields after every form action, including a refused one.
  // Keep the choice and the text after a failed save; let the reset happen after a successful one.
  const saved = useRef(false);
  const [state, action] = useActionState(async (previous: EditorState & { advance?: boolean }, form: FormData): Promise<EditorState & { advance?: boolean }> => {
    let next: EditorState;
    try { next = await save(opened, previous, form); }
    catch (error) { unstable_rethrow(error); next = { error: unknown, unknown: true }; } // e.g. a lost connection
    saved.current = !next.error;
    return next.saved && addsEvent(opened, form) ? { ...next, advance: true } : next;
  }, {});
  const [advanced, setAdvanced] = useState(state);
  // The refreshed page may arrive before, with or after the result of the save.
  if (state.advance && state !== advanced && current.eventId !== opened.eventId) { setAdvanced(state); setOpened(current); }
  return { opened, state, action, saved };
}

export function CandidateStageForm({ companyId, recruitmentId, applicationId, current, stages }: {
  companyId: string; recruitmentId: string; applicationId: string; current: OpenedStage;
  stages: { id: string; name: string }[];
}) {
  // Choosing the stage the candidate is already in adds no history entry, so there is nothing newer to wait for.
  const { opened, state, action, saved } = useOpenedSave(current, unknownMove,
    moveCandidateStage.bind(null, companyId, recruitmentId, applicationId), (from, form) => form.get('stageId') !== (from.stageId ?? ''));
  return <form action={action} onReset={event => { if (!saved.current) event.preventDefault(); }}><Feedback state={state}/>
    <label>Aktualny etap kandydata
      <select name="stageId" key={opened.stageId ?? 'unassigned'} defaultValue={opened.stageId ?? ''}>
        <option value="">Nieprzypisany</option>
        {stages.map(stage => <option key={stage.id} value={stage.id}>{stage.name}</option>)}
      </select></label>
    <SubmitButton>Przesuń kandydata ręcznie</SubmitButton>
  </form>;
}

export function HumanDecisionForm({ companyId, recruitmentId, applicationId, current }: {
  companyId: string; recruitmentId: string; applicationId: string; current: OpenedDecision;
}) {
  const { state, action, saved } = useOpenedSave(current, unknownDecision,
    saveHumanDecision.bind(null, companyId, recruitmentId, applicationId), () => true);
  return <form action={action} onReset={event => { if (!saved.current) event.preventDefault(); }}><Feedback state={state}/>
    <label>Decyzja człowieka
      <select name="decision" required defaultValue="">
        <option value="" disabled>Wybierz decyzję</option>
        {humanDecisions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
    <label>Uzasadnienie (obowiązkowe)
      <textarea name="reason" required minLength={10} maxLength={5000} rows={4} placeholder="Konkretny powód podjętej decyzji — minimum 10 znaków."/></label>
    <SubmitButton>Zapisz decyzję człowieka</SubmitButton>
    <p>System nie proponuje, nie wybiera i nie zapisuje decyzji automatycznie.</p>
  </form>;
}

export function AssessmentForm({ companyId, recruitmentId, applicationId, stageId, assessment }: {
  companyId: string; recruitmentId: string; applicationId: string; stageId: string; assessment?: Step4CandidateAssessment;
}) {
  const [status, setStatus] = useState<string>(assessment?.status ?? 'pending');
  const [notes, setNotes] = useState(assessment?.notes ?? '');
  const [updatedAt, setUpdatedAt] = useState<string | null>(assessment?.updated_at ?? null);
  const lastSaved = useRef(assessment?.notes ?? '');
  const versionRef = useRef<string | null>(assessment?.updated_at ?? null);
  const latest = useRef(notes);
  const saving = useRef(false);
  const [autosaving, setAutosaving] = useState(false);
  const statusSaving = useRef(false);
  const [resync, setResync] = useState(0);
  const [noteState, setNoteState] = useState('Zapis automatyczny po zakończeniu pisania.');
  latest.current = notes;

  // One serial save loop, started by the typing pause, by leaving the page and by unmount.
  const flush = useRef<() => void>(() => {});
  flush.current = () => {
    if (saving.current || statusSaving.current || latest.current === lastSaved.current) return;
    saving.current = true;
    setAutosaving(true);
    void (async () => {
      try {
        // Serial writes: a newer keystroke cannot overwrite its own earlier version.
        // Every accepted save returns the new DB CAS token before the next write.
        while (latest.current !== lastSaved.current) {
          const sent = latest.current;
          setNoteState('Zapisywanie notatki…');
          const result = await autosaveInterviewNote(companyId, recruitmentId, applicationId, stageId, sent, versionRef.current);
          if (!result.saved || !result.updatedAt) {
            setNoteState(result.error ?? 'Nie zapisano notatki.');
            break;
          }
          lastSaved.current = sent;
          versionRef.current = result.updatedAt;
          setUpdatedAt(result.updatedAt);
          if (latest.current === sent) setNoteState('Notatka zapisana.');
        }
      } catch {
        // SC-015t (#949): wywołanie odrzucone (np. zerwane połączenie) — notatka mogła zostać zapisana.
        // versionRef i lastSaved zostają bez zmian, więc następny autozapis wyśle ostatnią znaną wersję.
        setNoteState(noteUnknownResult);
      } finally {
        saving.current = false;
        setAutosaving(false);
      }
    })();
  };

  useEffect(() => {
    if (notes === lastSaved.current) return;
    const timer = setTimeout(() => flush.current(), 900);
    return () => clearTimeout(timer);
  }, [notes, resync]);

  // A link inside the app unmounts the form before the typing pause ends: save at once.
  // Closing or reloading the tab cannot wait for a save, so the browser asks first.
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (latest.current === lastSaved.current && !saving.current) return;
      flush.current();
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
      flush.current();
    };
  }, []);

  const [state, action] = useActionState(async (previous: AssessmentProgressState, form: FormData) => {
    // The status save also stores the typed note, so a pending autosave timer must not
    // send the same text with the previous row version while this save runs.
    const submitted = String(form.get('notes') ?? ''), previousSaved = lastSaved.current;
    lastSaved.current = submitted;
    statusSaving.current = true;
    try {
      const result = await saveAssessmentProgress(companyId, recruitmentId, applicationId, stageId, previous, form);
      if (result.saved && result.updatedAt) {
        versionRef.current = result.updatedAt;
        setUpdatedAt(result.updatedAt);
        if (latest.current === submitted) setNoteState('Notatka zapisana.');
      } else lastSaved.current = previousSaved;
      return result;
    } finally {
      statusSaving.current = false;
      // Text typed while the status was saving is autosaved with the new row version.
      setResync(count => count + 1);
    }
  }, {});
  // Every field here is controlled by React state, so the native reset that React runs after
  // an action is never useful: it only moves the status select away from that state.
  return <form action={action} onReset={event => event.preventDefault()}><Feedback state={state}/>
    <input type="hidden" name="expectedUpdatedAt" value={updatedAt ?? ''}/>
    <label>Status etapu<select name="status" value={status} onChange={e => setStatus(e.target.value)}>{assessmentStatuses.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    <label>Notatka / obserwacje z rozmowy<textarea name="notes" value={notes} onChange={e => { setNotes(e.target.value); setNoteState('Niezapisane zmiany…'); }} rows={6} maxLength={10000} required={status === 'completed' || status === 'skipped'}/></label>
    <p role="status">{noteState}</p>
    <p>Notatki zapisują się automatycznie; autor, czas i każda edycja są rejestrowane. Przy zakończeniu lub pominięciu etapu wpisz uzasadnienie.</p>
    {autosaving ? <button type="submit" disabled>Trwa zapis notatki…</button> : <SubmitButton>Zapisz status etapu</SubmitButton>}
  </form>;
}
