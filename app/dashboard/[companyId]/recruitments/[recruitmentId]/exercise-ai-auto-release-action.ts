'use server';
import { revalidatePath } from 'next/cache';
import { accessForSave } from '../../../../../lib/action-access';
import { exerciseContext } from '../../../../../lib/exercise-context';
import { exerciseAiAutoReleaseError, exerciseAiFailures, exerciseAiUnknown } from '../../../../../lib/exercise-ai-review';
import type { ExerciseAiAutoReleaseState } from '../../../../../lib/exercise-ai-review';

// R1-SWITCH: rekruter wybiera dla całej rekrutacji, czy sam zatwierdza zadania przygotowane
// przez AI, czy są zatwierdzane automatycznie. Uprawnienia, powiązanie firmy z rekrutacją
// i zamknięcie rekrutacji sprawdza baza (public.set_exercise_ai_auto_release); tu tylko
// odrzucamy wcześniej to, czego nie warto wysyłać. Ta akcja niczego nie wysyła kandydatom.
export async function setExerciseAiAutoRelease(companyId: string, recruitmentId: string,
  state: ExerciseAiAutoReleaseState, form: FormData): Promise<ExerciseAiAutoReleaseState> {
  const { refused, hidden, unread, unsaved } = exerciseAiFailures(state, exerciseAiUnknown.mode);
  if (process.env.EXERCISE_AI_ENABLED !== 'true') return hidden('Propozycje AI są wyłączone.');
  const modes = form.getAll('mode');
  if (modes.length !== 1 || (modes[0] !== 'manual' && modes[0] !== 'auto')) return refused('Wybierz jeden tryb zatwierdzania.');
  const access = await accessForSave(exerciseContext(companyId, recruitmentId));
  if (!access) return unread('Nie zapisano trybu z powodu chwilowego błędu. Spróbuj ponownie.');
  const { client, canEdit, editable } = access;
  if (!canEdit) return hidden('Masz dostęp tylko do odczytu.');
  if (!editable) return refused(exerciseAiAutoReleaseError('55000'));
  const enabled = modes[0] === 'auto';
  const result = await client.rpc('set_exercise_ai_auto_release', {
    target_company: companyId, target_recruitment: recruitmentId, enabled,
  });
  if (result.error || result.data !== enabled) return unsaved(result.error, exerciseAiAutoReleaseError(result.error?.code));
  revalidatePath(`/dashboard/${companyId}/recruitments/${recruitmentId}`, 'layout');
  return { autoRelease: enabled };
}
