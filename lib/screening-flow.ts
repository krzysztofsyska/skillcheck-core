import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './supabase/database.types';
import { prepareScreening } from './screening.ts';
import { screeningAiContract, screeningEvidenceAiContract } from './screening-ai.ts';
import { isUuid, type ScreeningRoute } from './screening-ui.ts';
import type { ScreeningDispatchResult } from './screening-dispatch.ts';
import { writeRejected } from './write-result.ts';

export class ScreeningNotFoundError extends Error {}

// SC-005as (#1039): unread = chwilowy błąd odczytu przed zleceniem; refused = baza odrzuciła zlecenie; unknown = nie
// wiadomo, czy je przyjęła, więc analiza może już czekać z zarezerwowanym kredytem. Pozostałe błędy to zwykły Error.
export class ScreeningCommandError extends Error {
  kind: 'unread' | 'refused' | 'unknown';
  constructor(kind: 'unread' | 'refused' | 'unknown', message: string) { super(message); this.kind = kind; }
}
// Odmowa to kod z writeRejected, PT4xx (np. PT409), wycofana transakcja (40001, 40P01) albo brak funkcji w API (PGRST202).
const refused = (code?: string) => writeRejected({ code }) || /^(PT4\d\d|40001|40P01|PGRST202)$/.test(code ?? '');

// Wysyła zlecenie raz i zwraca jego wiersz. Brak wiersza ani kodu odmowy niczego nie potwierdza.
async function commandRow<T>(request: PromiseLike<{ data: T[] | null; error: { code?: string } | null }>, failure: string): Promise<T> {
  let result;
  try { result = await request; } catch { throw new ScreeningCommandError('unknown', failure); }
  if (result.error?.code === 'PT402') throw new Error('Wykorzystano dostępny limit analiz CV. Wybierz pakiet PRESELEKCJA.');
  if (result.error) throw new ScreeningCommandError(refused(result.error.code) ? 'refused' : 'unknown', failure);
  if (!result.data?.[0]) throw new ScreeningCommandError('unknown', failure);
  return result.data[0];
}

// Verify identities in responses as well as filters: a malformed Data API/view
// response must never be used to build a CV report or AI provider payload.
const sameUuid = (actual: unknown, expected: unknown) =>
  isUuid(actual) && isUuid(expected) && actual.toLowerCase() === expected.toLowerCase();

export async function loadScreeningContext(client: SupabaseClient<Database>, route: ScreeningRoute) {
  if (!Object.values(route).every(isUuid)) throw new ScreeningNotFoundError('Nie znaleziono zgłoszenia.');
  const { companyId, recruitmentId, applicationId } = route;
  const application = await client.from('applications').select('*').eq('company_id', companyId).eq('recruitment_id', recruitmentId).eq('id', applicationId).maybeSingle();
  if (application.error) throw new Error('Nie udało się wczytać zgłoszenia.');
  if (!application.data || !sameUuid(application.data.id, applicationId)
    || !sameUuid(application.data.company_id, companyId)
    || !sameUuid(application.data.recruitment_id, recruitmentId)
    || !isUuid(application.data.candidate_id)) {
    throw new ScreeningNotFoundError('Nie znaleziono zgłoszenia.');
  }
  const recruitment = await client.from('recruitments').select('*').eq('company_id', companyId).eq('id', recruitmentId).maybeSingle();
  if (recruitment.error) throw new Error('Nie udało się wczytać rekrutacji.');
  if (!recruitment.data || !sameUuid(recruitment.data.id, recruitmentId)
    || !sameUuid(recruitment.data.company_id, companyId)
    || !isUuid(recruitment.data.position_id)) {
    throw new ScreeningNotFoundError('Nie znaleziono rekrutacji.');
  }
  const [position, document] = await Promise.all([
    client.from('positions').select('*').eq('company_id', companyId).eq('id', recruitment.data.position_id).maybeSingle(),
    client.from('candidate_documents').select('id,company_id,candidate_id,version,status,reviewed_by,reviewed_at,redacted_text').eq('company_id', companyId).eq('candidate_id', application.data.candidate_id).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (position.error || document.error) throw new Error('Nie udało się wczytać wymagań lub CV.');
  if (!position.data || !sameUuid(position.data.id, recruitment.data.position_id)
    || !sameUuid(position.data.company_id, companyId)) {
    throw new ScreeningNotFoundError('Nie znaleziono stanowiska.');
  }
  if (document.data && (!isUuid(document.data.id)
    || !sameUuid(document.data.company_id, companyId)
    || !sameUuid(document.data.candidate_id, application.data.candidate_id))) {
    throw new ScreeningNotFoundError('Nie znaleziono CV.');
  }
  return { companyId, application: application.data, recruitment: recruitment.data, position: position.data, document: document.data };
}

// SC-005y (#842): nieudany odczyt przy ponowieniu to nie nieaktualny wynik (nowa analiza jest liczona).
const retryReadError = 'Nie ponowiono analizy z powodu chwilowego błędu. Spróbuj ponownie.';

export async function runScreeningCommand(input: {
  client: SupabaseClient<Database>; canEdit: boolean; enabled: boolean; route: ScreeningRoute;
  command: 'start' | 'retry'; analysisId?: string; idempotencyKey: string;
  dispatch: (attempt: string) => Promise<ScreeningDispatchResult>;
  /** Explicitly start a new evidence-matrix (v2) analysis over a current v1 result. */
  upgrade?: boolean;
}) {
  if (!input.canEdit) throw new Error('Masz dostęp tylko do odczytu.');
  if (!input.enabled) throw new Error('Uruchamianie analizy AI jest obecnie wyłączone.');
  if (!isUuid(input.idempotencyKey)) throw new Error('Odśwież formularz i spróbuj ponownie.');
  const context = await loadScreeningContext(input.client, input.route).catch(error => {
    if (error instanceof ScreeningNotFoundError) throw error;
    throw new ScreeningCommandError('unread', input.command === 'retry' ? retryReadError : error.message);
  });
  const prepared = prepareScreening(context);
  let attemptId: string | null;
  if (input.command === 'retry') {
    if (!isUuid(input.analysisId)) throw new Error('Nie znaleziono analizy.');
    const analysis = await input.client.from('screening_analysis_versions').select('id,execution_status,stale_at,input_fingerprint').eq('company_id', input.route.companyId).eq('application_id', input.route.applicationId).eq('recruitment_id', input.route.recruitmentId).eq('id', input.analysisId).maybeSingle();
    if (analysis.error) throw new ScreeningCommandError('unread', retryReadError);
    if (!analysis.data || analysis.data.stale_at || analysis.data.input_fingerprint !== prepared.fingerprint) throw new Error('Wynik jest nieaktualny. Uruchom nową analizę.');
    const row = await commandRow(input.client.rpc('retry_screening_analysis', { target_analysis: analysis.data.id, request_idempotency_key: input.idempotencyKey }),
      'Nie można ponowić tej analizy. Odśwież stronę i sprawdź jej stan.');
    attemptId = row.attempt_id;
  } else {
    // A current pre-Step 3 (v1) analysis keeps its own contract: start_screening_analysis
    // reuses an active (pending/processing) or completed analysis only on the same contract, so a v2 request
    // would create (and bill) a second analysis for "Ponów wysłanie" or "Sprawdź
    // aktualny wynik". v2 is used for every new analysis: no current result, changed
    // material, a reanalysis request, or the explicit upgrade action.
    const latest = await input.client.from('screening_analysis_versions')
      .select('id,execution_status,stale_at,input_fingerprint,result_schema_version,prompt_version')
      .eq('company_id', input.route.companyId).eq('application_id', input.route.applicationId).eq('recruitment_id', input.route.recruitmentId)
      .order('analysis_version', { ascending: false }).limit(1).maybeSingle();
    if (latest.error) throw new ScreeningCommandError('unread', 'Nie udało się rozpocząć analizy. Odśwież stronę.');
    const currentLegacy = !input.upgrade && !!latest.data && !latest.data.stale_at
      && latest.data.input_fingerprint === prepared.fingerprint
      && latest.data.result_schema_version === screeningAiContract.result_schema_version
      && latest.data.prompt_version === screeningAiContract.prompt_version;
    let reuseLegacy = currentLegacy && (latest.data?.execution_status === 'pending' || latest.data?.execution_status === 'processing');
    if (currentLegacy && latest.data?.execution_status === 'completed') {
      const review = await input.client.from('screening_result_reviews').select('disposition')
        .eq('company_id', input.route.companyId).eq('analysis_id', latest.data.id)
        .order('review_version', { ascending: false }).limit(1).maybeSingle();
      if (review.error) throw new ScreeningCommandError('unread', 'Nie udało się rozpocząć analizy. Odśwież stronę.');
      reuseLegacy = review.data?.disposition !== 'needs_reanalysis';
    }
    const contract = reuseLegacy ? screeningAiContract : screeningEvidenceAiContract;
    const row = await commandRow(input.client.rpc('start_screening_analysis', {
      target_application: input.route.applicationId, expected_input_fingerprint: prepared.fingerprint,
      expected_payload_schema_version: contract.payload_schema_version, requested_result_schema_version: contract.result_schema_version,
      requested_prompt_version: contract.prompt_version, requested_provider: contract.provider, requested_model: contract.model,
      requested_model_revision: contract.model_revision, request_idempotency_key: input.idempotencyKey,
    }), 'Nie udało się rozpocząć analizy. Dane mogły się zmienić — odśwież stronę.');
    attemptId = row.attempt_id;
    if (row.execution_status === 'completed') return { saved: true, message: 'Wczytano aktualny, istniejący wynik.' };
  }
  // Only a capability returned by the authenticated RPC is ever signed/dispatched.
  // Wiersz bez próby: analiza może być zapisana, ale nie ma czego wysłać, więc to nie odmowa.
  if (!attemptId) throw new ScreeningCommandError('unknown', 'Nie udało się przygotować zadania analizy.');
  try {
    const result = await input.dispatch(attemptId);
    if (result.accepted) return { saved: true, message: 'Zlecono analizę. Wynik pojawi się po zakończeniu przetwarzania.' };
  } catch { /* Never expose network errors or configuration to the browser. */ }
  return { saved: true, message: 'Zadanie zapisano, ale nie potwierdzono jego wysłania. Odśwież stan; jeśli nadal oczekuje, wybierz „Ponów wysłanie”.' };
}
