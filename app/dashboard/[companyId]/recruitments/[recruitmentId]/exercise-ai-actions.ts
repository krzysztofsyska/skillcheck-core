'use server';
import { revalidatePath } from 'next/cache';
import { accessForSave, accessReadFailed } from '../../../../../lib/action-access';
import { exerciseContext } from '../../../../../lib/exercise-context';
import { exerciseAiApprovalError, exerciseAiFailures, exerciseAiUnknown, validExerciseAiApprovalContext } from '../../../../../lib/exercise-ai-review';
import type { ExerciseAiApprovalContext, ExerciseAiFailure } from '../../../../../lib/exercise-ai-review';
import { parseExerciseFormData } from '../../../../../lib/exercise-definition';
import type { Json } from '../../../../../lib/supabase/database.types';
import { bindMethodToDefinitions } from '../../../../../lib/method-binding';

export async function approveExerciseAiProposal(companyId: string, context: ExerciseAiApprovalContext,
  state: ExerciseAiFailure & {approved?:boolean}, form: FormData): Promise<ExerciseAiFailure & {approved?:boolean}> {
  const {refused,rejected,hidden,unread,unsaved}=exerciseAiFailures(state,exerciseAiUnknown.approve);
  if (process.env.EXERCISE_AI_ENABLED!=='true') return hidden('Propozycje AI są wyłączone.');
  if(!validExerciseAiApprovalContext(context)) return refused('Odśwież stronę, aby wczytać propozycję.');
  const confirmed=form.getAll('confirm');
  if(confirmed.length!==1 || confirmed[0]!=='yes') return refused('Potwierdź przeczytanie zadania i kryteriów.');
  const access=await accessForSave(exerciseContext(companyId,context.recruitmentId));
  if(!access) return unread('Nie zatwierdzono propozycji z powodu chwilowego błędu. Spróbuj ponownie.');
  const {client,canEdit,editable,base}=access;
  if(!canEdit) return hidden('Masz dostęp tylko do odczytu.');
  if(!editable) return refused(exerciseAiApprovalError('55000'));
  // Check the exercise as well as the identifiers enforced independently by the RPC.
  const read=await client.rpc('read_exercise_ai_proposal',{
    target_company:companyId,target_recruitment:context.recruitmentId,target_definition:context.definitionId,
  });
  // Ten odczyt niczego nie zatwierdza: przy pierwszej próbie jego błąd to nadal „nie udało się”, nie wynik nieznany.
  if(read.error) return ['PT404','PT409','42501'].includes(read.error.code)
    ? rejected(exerciseAiApprovalError(read.error.code)) : unread(exerciseAiApprovalError(read.error.code));
  const row=read.data?.definitionEntry;
  if(!row || row.company_id!==companyId || row.recruitment_id!==context.recruitmentId ||
    row.exercise_id!==context.exerciseId || row.id!==context.definitionId) return rejected(exerciseAiApprovalError('PT404'));
  if(row.position_updated_at!==context.positionUpdatedAt) return rejected(exerciseAiApprovalError('PT409'));
  const result=await client.rpc('approve_exercise_ai_proposal',{
    target_company:companyId,target_recruitment:context.recruitmentId,target_definition:context.definitionId,
    expected_position_updated_at:context.positionUpdatedAt,
  });
  if(result.error || !result.data) return unsaved(result.error,exerciseAiApprovalError(result.error?.code));
  // SC-METHOD / #275: zatwierdzana definicja ma mieć zapisaną wersję profilu metody, z którą powstała
  // (także gdy wcześniejsze powiązanie się nie udało). Błąd powiązania nie zmienia wyniku zatwierdzenia.
  await bindMethodToDefinitions(client,companyId,context.recruitmentId);
  revalidatePath(base,'layout');
  return {approved:true};
}

export async function editExerciseAiProposal(companyId:string,context:ExerciseAiApprovalContext,
  currentPositionUpdatedAt:string,state:ExerciseAiFailure & {entryId?:string},form:FormData):Promise<ExerciseAiFailure & {entryId?:string}> {
  const {refused,hidden,unread,unsaved}=exerciseAiFailures(state,exerciseAiUnknown.edit);
  if(process.env.EXERCISE_AI_ENABLED!=='true') return hidden('Propozycje AI są wyłączone.');
  if(!validExerciseAiApprovalContext(context)) return refused('Odśwież stronę, aby wczytać propozycję.');
  let definition;
  try {definition=parseExerciseFormData(form);} catch(error) {return refused(error instanceof Error ? error.message : 'Nieprawidłowa definicja zadania.');}
  const access=await accessForSave(exerciseContext(companyId,context.recruitmentId));
  if(!access) return unread(accessReadFailed);
  const {client,canEdit,editable,base}=access;
  if(!canEdit || !editable) return refused('Nie można teraz edytować zadania w tej rekrutacji.');
  const result=await client.rpc('edit_exercise_ai_proposal',{
    target_company:companyId,target_recruitment:context.recruitmentId,target_definition:context.definitionId,
    expected_position_updated_at:context.positionUpdatedAt,new_definition:definition as unknown as Json,
    expected_current_position_updated_at:currentPositionUpdatedAt,
  });
  if(result.error || !result.data) return unsaved(result.error,result.error?.code==='PT409' ? exerciseAiApprovalError('PT409') : 'Nie udało się zapisać korekty. Odśwież stronę i spróbuj ponownie.');
  // SC-METHOD / #275: korekta tworzy nową wersję definicji wewnątrz bazy — powiąż ją z wersją profilu metody.
  await bindMethodToDefinitions(client,companyId,context.recruitmentId);
  revalidatePath(base,'layout');return {entryId:result.data};
}

export async function rejectExerciseAiProposal(companyId:string,context:ExerciseAiApprovalContext,
  state:ExerciseAiFailure & {rejected?:boolean},form:FormData):Promise<ExerciseAiFailure & {rejected?:boolean}> {
  const {refused,hidden,unread,unsaved}=exerciseAiFailures(state,exerciseAiUnknown.reject);
  if(process.env.EXERCISE_AI_ENABLED!=='true') return hidden('Propozycje AI są wyłączone.');
  if(!validExerciseAiApprovalContext(context)) return refused('Odśwież stronę, aby wczytać propozycję.');
  const reasons=form.getAll('reason');
  if(reasons.length!==1 || typeof reasons[0]!=='string' || !reasons[0].trim() || reasons[0].length>1000) return refused('Podaj powód odrzucenia do 1000 znaków.');
  const access=await accessForSave(exerciseContext(companyId,context.recruitmentId));
  if(!access) return unread(accessReadFailed);
  const {client,canEdit,editable,base}=access;
  if(!canEdit || !editable) return (canEdit ? refused : hidden)('Nie można teraz odrzucić propozycji w tej rekrutacji.');
  const result=await client.rpc('reject_exercise_ai_proposal',{
    target_company:companyId,target_recruitment:context.recruitmentId,target_definition:context.definitionId,
    expected_position_updated_at:context.positionUpdatedAt,rejection_reason:reasons[0].trim(),
  });
  if(result.error || !result.data) return unsaved(result.error,result.error?.code==='PT409' ? exerciseAiApprovalError('PT409') : 'Nie można odrzucić tej wersji. Odśwież stronę — mogła już zostać zatwierdzona.');
  revalidatePath(base,'layout');return {rejected:true};
}

