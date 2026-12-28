'use server';
import { revalidatePath } from 'next/cache';
import { createClient } from '../../../lib/supabase/server';
import { parsePipelineForm } from '../../../lib/sales-pipeline';
import { writeRejected } from '../../../lib/write-result';
// unknown (SC-019p, #1047): wynik wcześniejszej próby zapisu nie jest znany; znika dopiero po potwierdzonym zapisie.
export type PipelineState = { message: string; done: boolean; unknown?: true };
// Ten sam tekst pokazuje pipeline-form.tsx, gdy serwer nie odpowie (plik „use server” nie może go wyeksportować).
const unknownSave = 'Nie wiemy, czy zmiany zostały zapisane. Dane pozostały w formularzu. Zanim spróbujesz ponownie, otwórz to zgłoszenie w nowej karcie i sprawdź, czy najnowszy wpis w sekcji „Historia zmian” ma Twoje ustalenia.';
// Odmowa to też PT4xx, wycofana transakcja (40001, 40P01) i brak funkcji w API (PGRST202), jak w SC-005ar.
const refused = (error: { code?: string }) => writeRejected(error) || /^(PT4\d\d|40001|40P01|PGRST202)$/.test(error.code ?? '');
export async function savePipeline(state: PipelineState, form: FormData): Promise<PipelineState> {
  const input = parsePipelineForm(form);
  const unknown: PipelineState = { message: unknownSave, done: false, unknown: true };
  // Odmowa: przy pierwszej próbie sam komunikat, po nieznanym wyniku także przypomnienie o wcześniejszej próbie.
  const refuse = (first: string, retry = first): PipelineState => state.unknown
    ? { message: `${retry} Wcześniejsza próba mogła się jednak udać. ${unknownSave}`, done: false, unknown: true }
    : { message: first, done: false };
  const failure = refuse('Nie udało się zapisać. Sprawdź dane i uprawnienia, a następnie spróbuj ponownie.',
    'Ta ponowna próba nic nie zapisała. Sprawdź dane i uprawnienia.');
  if (!input) return failure;
  let client;
  try {
    client = await createClient();
    const { data: { user }, error: authError } = await client.auth.getUser();
    if (authError || !user) return failure;
  } catch { return failure; }
  let result;
  try { result = await client.rpc('save_sales_pipeline', input); }
  catch { return unknown; }
  if (result.error) return refused(result.error) ? failure : unknown;
  switch (result.data as string | null) {
    case 'ok': break;
    // Udana wcześniejsza próba podniosła wersję, więc po nieznanym wyniku konflikt nie znaczy zmiany przez kogoś innego.
    case 'conflict': return state.unknown
      ? { done: false, unknown: true, message: 'Ta próba nic nie zapisała: zgłoszenie ma już nowszą wersję, być może z Twojej wcześniejszej próby. Skopiuj swoją notatkę, odśwież stronę i porównaj ją z najnowszym wpisem w sekcji „Historia zmian”.' }
      : { done: false, message: 'Ktoś zmienił to zgłoszenie. Skopiuj swoją notatkę i odśwież stronę przed kolejnym zapisem.' };
    case 'closed': return state.unknown
      ? { done: false, unknown: true, message: 'Ta próba nic nie zapisała: zgłoszenie jest już zakończone, być może po Twojej wcześniejszej próbie. Odśwież stronę i sprawdź najnowszy wpis w sekcji „Historia zmian”.' }
      : { done: false, message: 'To zgłoszenie jest już zakończone. Odśwież stronę.' };
    case 'company_required': return refuse('Przed oznaczeniem wygranej wybierz firmę klienta.');
    case 'company_not_found': return refuse('Wybrana firma już nie istnieje. Wyszukaj ją ponownie.');
    case 'sales_lead_forbidden': case 'invalid': case 'not_found': return failure;
    default: return unknown;
  }
  revalidatePath('/operator/sales'); revalidatePath('/operator/sales/' + input.target_lead); revalidatePath('/operator/leads');
  return { message: 'Zmiany zapisane.', done: true };
}
