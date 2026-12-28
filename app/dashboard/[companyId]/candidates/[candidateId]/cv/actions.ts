"use server";
import { revalidatePath } from "next/cache";
import { accessForSave, accessReadFailed } from "../../../../../../lib/action-access";
import { companyAccess } from "../../../../../../lib/company-access";
import { readCvInput, suggestRedaction, validateCvText } from "../../../../../../lib/cv-text";
import type { EditorState } from "../../../../../../lib/position-fields";
import { afterUnknown, readOnly, retryRefused, writeRejected } from "../../../../../../lib/write-result";

const candidateReadFailed = "Nie zapisano CV z powodu chwilowego błędu. Spróbuj ponownie.";
const path = (companyId: string, candidateId: string) => `/dashboard/${companyId}/candidates/${candidateId}/cv`;
const failed = "Nie udało się zapisać CV. Sprawdź, czy moduł CV jest już uruchomiony. Dane pozostały w formularzu.";
const unknownCv = "Nie wiemy, czy CV zostało zapisane. Dane pozostały w formularzu. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie CV tego kandydata, czy nowe CV jest na liście dokumentów.";

export async function addCv(companyId: string, candidateId: string, state: EditorState, form: FormData): Promise<EditorState> {
  const access = await accessForSave(companyAccess(companyId));
  // SC-005al (#965): po nieznanym wyniku chwilowy błąd odczytu nie może mówić „nie zapisano”.
  if (!access) return state.unknown ? { error: unknownCv, unknown: true } : { error: accessReadFailed };
  const {client,canEdit} = access;
  if (!canEdit) return readOnly(state);
  const {data:candidate,error} = await client.from('candidates').select('first_name,last_name').eq('company_id',companyId).eq('id',candidateId).maybeSingle();
  // SC-005v (#835): chwilowy błąd odczytu to nie brak wiersza; 22P02 (zły uuid) nie jest chwilowy.
  if (error && error.code !== '22P02') return state.unknown ? {error:unknownCv,unknown:true} : {error:candidateReadFailed};
  if (error || !candidate) return afterUnknown(state,"Nie znaleziono kandydata w tej firmie.",unknownCv);
  let source_text;
  try { source_text = await readCvInput(form); }
  catch (error) { return afterUnknown(state,error instanceof Error ? error.message : "Sprawdź tekst CV.",unknownCv); }
  const redacted_text = suggestRedaction(source_text,[candidate.first_name,candidate.last_name]);
  const result = await client.from('candidate_documents').insert({company_id:companyId,candidate_id:candidateId,source_text,redacted_text});
  if(result.error && writeRejected(result.error)) return afterUnknown(state,state.unknown ? retryRefused : failed,unknownCv);
  if(result.error) return {error:unknownCv,unknown:true};
  revalidatePath(path(companyId,candidateId));
  return {saved:true};
}

export async function editCv(companyId: string, candidateId: string, documentId: string, version: number, _state: EditorState, form: FormData): Promise<EditorState> {
  const access = await accessForSave(companyAccess(companyId));
  if (!access) return { error: accessReadFailed };
  const {client,canEdit} = access;
  if (!canEdit) return {error:"Masz dostęp tylko do odczytu."};
  let redacted_text;
  try { redacted_text = validateCvText(String(form.get('redacted_text') ?? '')); }
  catch(error) {return {error:error instanceof Error ? error.message : "Sprawdź tekst."};}
  const result = await client.from('candidate_documents').update({redacted_text}).eq('company_id',companyId).eq('candidate_id',candidateId).eq('id',documentId).eq('version',version).select('id').maybeSingle();
  if(result.error) return {error:failed};
  if(!result.data) return {error:"Dokument zmienił się w innym oknie. Skopiuj swoje poprawki, odśwież stronę i porównaj wersje."};
  revalidatePath(path(companyId,candidateId));
  return {saved:true};
}

export async function reviewCv(companyId: string, candidateId: string, documentId: string, version: number, _state: EditorState, form: FormData): Promise<EditorState> {
  const access = await accessForSave(companyAccess(companyId));
  if (!access) return { error: accessReadFailed };
  const {client,canEdit} = access;
  if (!canEdit) return {error:"Masz dostęp tylko do odczytu."};
  if(form.get('confirmed') !== 'on') return {error:"Najpierw sprawdź tekst i potwierdź usunięcie danych identyfikujących."};
  const {data,error} = await client.from('candidate_documents').select('id').eq('company_id',companyId).eq('candidate_id',candidateId).eq('id',documentId).maybeSingle();
  if(error && error.code !== '22P02') return {error:"Nie zatwierdzono dokumentu z powodu chwilowego błędu. Spróbuj ponownie."};
  if(error || !data) return {error:"Nie znaleziono dokumentu."};
  const result = await client.rpc('review_candidate_document',{document_id:documentId,expected_version:version});
  if(result.error) return {error:failed};
  if(!result.data) return {error:"Dokument zmienił się. Odśwież stronę i sprawdź najnowszą wersję przed zatwierdzeniem."};
  revalidatePath(path(companyId,candidateId));
  return {saved:true};
}
