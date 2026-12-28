'use server';
import { revalidatePath } from 'next/cache';
import { loadBehaviorContext, type BehaviorRoute } from '../../../../../lib/behavior-context';
import { observationCheck, observationUnknown, parseExerciseObservations } from '../../../../../lib/exercise-observation';
import { behaviorSchemaMissing } from '../../../../../lib/behavior-assessment';
import { accessForSave, accessReadFailed } from '../../../../../lib/action-access';
import { exerciseUuid } from '../../../../../lib/exercise-context';
import { afterUnknown, retryRefused, writeRejected, type EditorState } from '../../../../../lib/write-result';

// SC-016ar (#1031): po zerwanym połączeniu, odpowiedzi 5xx albo błędzie bez kodu obserwacje mogły się zapisać. Odmowa to
// kod z writeRejected, PT4xx (np. PT409: zmieniona wersja), wycofana transakcja (40001, 40P01) albo brak funkcji w API (PGRST202).
const refused = (code?: string) => writeRejected({ code }) || /^(PT4\d\d|40001|40P01|PGRST202)$/.test(code ?? '');

export async function saveExerciseObservations(route: BehaviorRoute, definitionId: string, version: number,
  state: EditorState & {entryId?: string}, form: FormData): Promise<EditorState & {entryId?: string}> {
  const access=await accessForSave(loadBehaviorContext(route));
  // Po wyniku nieznanym błąd odczytu przed zapisem nie może mówić, że nic nie zapisano.
  if(!access) return state.unknown?observationUnknown:{error:accessReadFailed};
  const {client,canEdit}=access;
  if(!canEdit) return afterUnknown(state,'Masz dostęp tylko do odczytu.',observationCheck);
  if(!exerciseUuid.test(definitionId)||!Number.isInteger(version)||version<0||version>=2147483647) return afterUnknown(state,'Nieprawidłowa wersja. Odśwież stronę.',observationCheck);
  const rubric=await client.from('exercise_definition_entries').select('*').eq('company_id',route.companyId)
    .eq('recruitment_id',route.recruitmentId).eq('id',definitionId).maybeSingle();
  if(rubric.error||!rubric.data) return afterUnknown(state,'Nie udało się odczytać wersji zadania w tej rekrutacji.',observationCheck);
  let value;
  try {value=parseExerciseObservations(rubric.data.definition,form);}
  catch(error){return afterUnknown(state,error instanceof Error?error.message:'Sprawdź obserwacje.',observationCheck);}
  const result=await client.rpc('save_exercise_observations',{target_application:route.applicationId,target_definition:definitionId,
    expected_version:version,new_work_sample:value.workSample,new_observations:value.observations});
  // Funkcja zawsze zwraca id wpisu albo zgłasza błąd, więc odpowiedź bez id też nie mówi, co się stało.
  if(result.error?!refused(result.error.code):!result.data) return observationUnknown;
  if(result.error){
    const code=result.error.code;
    return afterUnknown(state,state.unknown?retryRefused:code==='PT409'?'Ocena zmieniła się w innym oknie. Skopiuj zmiany, odśwież i porównaj historię.':
      code==='42501'?'Nie masz uprawnień do tej oceny.':code==='55000'?'Proces jest zamknięty dla nowych ocen.':
      behaviorSchemaMissing(code)?'Zapis obserwacji nie jest jeszcze dostępny w tym środowisku.':
      'Nie udało się potwierdzić zapisu. Dane pozostały w formularzu; sprawdź historię przed ponowieniem.',observationCheck);
  }
  revalidatePath(`/dashboard/${route.companyId}/recruitments/${route.recruitmentId}/applications/${route.applicationId}/exercises`,'layout');
  return {entryId:result.data};
}
