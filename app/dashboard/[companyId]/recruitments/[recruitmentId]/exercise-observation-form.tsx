'use client';
import {useActionState,useState} from 'react';
import {unstable_rethrow} from 'next/navigation';
import {saveExerciseObservations} from './exercise-observation-actions';
import {behaviorRatings} from '../../../../../lib/behavior-assessment';
import {observationUnknown} from '../../../../../lib/exercise-observation';
import {useUnsavedChangesWarning} from '../../../../../lib/unsaved-changes';
import type {EditorState} from '../../../../../lib/write-result';
import type {BehaviorRoute} from '../../../../../lib/behavior-context';
import type {ExerciseDefinitionEntry,ExerciseObservationEntry} from '../../../../../lib/supabase/database.types';
export function ExerciseObservationForm({route,rubric,entry}:{route:BehaviorRoute;rubric:ExerciseDefinitionEntry;entry?:ExerciseObservationEntry}) {
  const [opened]=useState({route,definitionId:rubric.id});
  const [version,setVersion]=useState(entry?.version??0);
  const [sample,setSample]=useState(entry?.work_sample??'');
  const [rows,setRows]=useState(rubric.definition.criteria.map((_,index)=>({rating:entry?.observations[index]?.rating??'insufficient_data',evidence:entry?.observations[index]?.evidence??''})));
  const values=JSON.stringify([sample,rows]);
  // Treść ostatniego potwierdzonego zapisu; odmowa i wynik nieznany jej nie zmieniają.
  const [saved,setSaved]=useState(values);
  const [state,action,pending]=useActionState(async(previous:EditorState&{entryId?:string},form:FormData):Promise<EditorState&{entryId?:string}>=>{
    let result;
    try {result=await saveExerciseObservations(opened.route,opened.definitionId,version,previous,form);}
    // Bez odpowiedzi serwera wynik też jest nieznany, a wyjątek zastąpiłby wypełniony formularz ekranem błędu.
    catch(error){unstable_rethrow(error);return observationUnknown;}
    // `values` to treść z chwili wysłania: pola są zablokowane do końca zapisu.
    if(result.entryId){setVersion(v=>v+1);setSaved(values);}return result;
  },{});
  useUnsavedChangesWarning(pending||values!==saved);
  return <form action={action} onReset={event=>event.preventDefault()}>
    {state.error&&<p role="alert">{state.error}</p>}
    {state.entryId&&!state.error&&<p role="status">Zapisano wersję oceny {version}. Poprzednie wpisy pozostają w historii.</p>}
    <p>Ocena nie zapisuje się sama. Odświeżenie lub zamknięcie strony usunie zmiany, których nie zapiszesz.</p>
    <fieldset disabled={pending}><legend>Obserwacje wykonania — wersja zadania {rubric.version}</legend>
      <label>Tekst lub opis wykonanej pracy<textarea name="workSample" maxLength={20000} value={sample} onChange={e=>setSample(e.target.value)}/></label>
      {rubric.definition.criteria.map((criterion,index)=><fieldset key={index}><legend>{criterion.competency}</legend>
        <p>Poniżej wymagań: {criterion.below}</p><p>Zgodnie z wymaganiami: {criterion.meets}</p><p>Powyżej wymagań: {criterion.above}</p>
        <label>Ocena — {criterion.competency}<select name="rating" value={rows[index].rating} onChange={e=>setRows(values=>values.map((row,i)=>i===index?{...row,rating:e.target.value as typeof row.rating}:row))}>
          {behaviorRatings.map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </select></label>
        <label>Dowody i uzasadnienie — {criterion.competency}<textarea name="evidence" maxLength={10000} required={rows[index].rating!=='insufficient_data'} value={rows[index].evidence}
          onChange={e=>setRows(values=>values.map((row,i)=>i===index?{...row,evidence:e.target.value}:row))}/></label>
      </fieldset>)}
      <button type="submit">{pending?'Zapisywanie…':'Zapisz obserwacje'}</button>
    </fieldset>
  </form>;
}
