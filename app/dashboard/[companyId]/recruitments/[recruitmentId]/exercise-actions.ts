'use server';
import { revalidatePath } from 'next/cache';
import { companyAccess } from '../../../../../lib/company-access';
import { accessForSave, accessReadFailed } from '../../../../../lib/action-access';
import { parseExerciseFormData } from '../../../../../lib/exercise-definition';
import { validExerciseEditorContext, exerciseSaveError } from '../../../../../lib/exercise-editor';
import type { ExerciseEditorContext } from '../../../../../lib/exercise-editor';
import { bindMethodToDefinitions } from '../../../../../lib/method-binding';
import { afterUnknown, retryRefused, writeRejected } from '../../../../../lib/write-result';
import type { EditorState } from '../../../../../lib/write-result';

// SC-014ae (#1018): po zerwanym połączeniu, odpowiedzi 5xx albo błędzie bez kodu zadanie mogło już zostać zapisane.
// Odmowa to kod z writeRejected, PT4xx (np. PT409: zmieniona wersja albo profil), wycofana transakcja (40001, 40P01)
// albo brak funkcji w API (PGRST202).
const saveRefused = (code?: string) => writeRejected({ code }) || /^(PT4\d\d|40001|40P01|PGRST202)$/.test(code ?? '');
// Odświeżenie „Utwórz zadanie” zaczyna kolejne nowe zadanie, więc nowego trzeba szukać na liście, a nie w historii.
const checkNew = 'Skopiuj wpisaną treść, otwórz listę zadań (link „← Zadania” na górze strony) i sprawdź, czy to zadanie już na niej jest '
  + '(jeśli lista ma więcej stron, także pod „Następne zadania”), zanim spróbujesz ponownie.';
const checkVersion = 'Skopiuj wpisaną treść, otwórz to zadanie z listy zadań (link „← Zadania” na górze strony) i sprawdź w sekcji '
  + '„Historia definicji”, czy jest tam nowa wersja z Twoimi zmianami, zanim spróbujesz ponownie.';

export async function saveExerciseDefinition(companyId: string, context: ExerciseEditorContext,
  state: EditorState & { entryId?: string }, form: FormData): Promise<EditorState & { entryId?: string }> {
  const check = context?.expectedVersion ? checkVersion : checkNew;
  const unknownResult: EditorState = { error: `Nie wiemy, czy zadanie zostało zapisane. ${check}`, unknown: true };
  const access = await accessForSave(companyAccess(companyId));
  // Po wyniku nieznanym błąd odczytu przed zapisem nie może mówić, że nic nie zapisano.
  if (!access) return state.unknown ? unknownResult : { error: accessReadFailed };
  const { client, canEdit } = access;
  if (!canEdit) return afterUnknown(state, 'Masz dostęp tylko do odczytu.', check);
  if (!context || !validExerciseEditorContext(context)) return afterUnknown(state, 'Odśwież stronę, aby wczytać bieżące dane zadania.', check);
  let definition;
  try { definition = parseExerciseFormData(form); }
  catch (error) { return afterUnknown(state, error instanceof Error ? error.message : 'Sprawdź pola zadania.', check); }
  // Reject a foreign recruitment even when the caller belongs to both companies.
  const recruitment = await client.from('recruitments').select('id').eq('company_id', companyId)
    .eq('id', context.recruitmentId).maybeSingle();
  if (recruitment.error) return state.unknown ? unknownResult : { error: 'Nie udało się sprawdzić rekrutacji. Dane pozostają w formularzu.' };
  if (!recruitment.data) return afterUnknown(state, 'Nie znaleziono rekrutacji w tej firmie.', check);
  // SQL independently checks membership, workflow, rubric, stable ID and both versions.
  const result = await client.rpc('save_exercise_definition', {
    target_recruitment: context.recruitmentId, target_exercise: context.exerciseId,
    new_definition: definition, expected_version: context.expectedVersion,
    expected_position_id: context.positionId, expected_position_updated_at: context.positionUpdatedAt,
  });
  if (result.error && !saveRefused(result.error.code)) return unknownResult;
  if (result.error) return afterUnknown(state, state.unknown ? retryRefused : exerciseSaveError(result.error.code), check);
  // Funkcja zawsze zwraca id nowej wersji albo zgłasza błąd, więc odpowiedź bez niego też nie mówi, co się stało.
  if (!result.data) return unknownResult;
  // SC-METHOD / #275: zapisz, z którą zatwierdzoną wersją profilu metody powstała ta wersja zadania.
  // Zadanie jest już zapisane; błąd powiązania trafia do logu i nie zmienia wyniku (lib/method-binding.ts).
  await bindMethodToDefinitions(client, companyId, context.recruitmentId);
  revalidatePath(`/dashboard/${companyId}/recruitments/${context.recruitmentId}/exercises`, 'layout');
  return { entryId: result.data };
}
