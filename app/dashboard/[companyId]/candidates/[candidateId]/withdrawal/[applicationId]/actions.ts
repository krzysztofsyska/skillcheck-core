'use server';
import { revalidatePath } from 'next/cache';
import { companyAccess } from '../../../../../../../lib/company-access';
import { isUuid } from '../../../../../../../lib/screening-report';
import {
  WITHDRAWAL_CONFIRMATION, finishedText, withdrawalError, withdrawalMessages, withdrawalStage, type WithdrawalState,
} from '../../../../../../../lib/application-withdrawal';

export type WithdrawalRoute = { companyId: string; candidateId: string; applicationId: string };

export async function recordWithdrawal(route: WithdrawalRoute, _state: WithdrawalState, form: FormData): Promise<WithdrawalState> {
  const { companyId, candidateId, applicationId } = route;
  const { client, canEdit } = await companyAccess(companyId);
  if (!canEdit) return { error: withdrawalMessages.readOnly };
  if (!isUuid(candidateId) || !isUuid(applicationId)) return { error: withdrawalMessages.missing };
  // Zgłoszenie innej firmy i zgłoszenie nieistniejące dają tu ten sam brak wiersza i tę samą odpowiedź.
  const application = await client.from('applications').select('id,recruitment_id,status')
    .eq('company_id', companyId).eq('candidate_id', candidateId).eq('id', applicationId).maybeSingle();
  if (application.error) return { error: withdrawalMessages.refresh };
  if (!application.data) return { error: withdrawalMessages.missing };
  if (form.get('confirmation') !== WITHDRAWAL_CONFIRMATION) return { error: withdrawalMessages.confirm };
  const requestKey = form.get('request_key');
  if (!isUuid(requestKey)) return { error: withdrawalMessages.refresh };

  const stage = withdrawalStage(application.data.status);
  if (stage === 'finished') return { error: finishedText(application.data.status) };
  if (stage === 'open') {
    // Z przeglądarki pochodzi tylko klucz żądania. Zakres i powód są stałe, a kandydata wyznacza baza.
    const result = await client.rpc('withdraw_competency_test_access', {
      scope: { kind: 'application', application_id: application.data.id, reason: 'candidate_withdrawn' },
      request_key: requestKey,
    });
    if (result.error) return { error: withdrawalError(result.error.code, result.error.details) };
    const receipt = result.data;
    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) || receipt.withdrawn !== true) {
      return { error: withdrawalMessages.unknown };
    }
  }
  revalidatePath(`/dashboard/${companyId}/candidates/${candidateId}`, 'layout');
  revalidatePath(`/dashboard/${companyId}/recruitments/${application.data.recruitment_id}`, 'layout');
  return { saved: true, message: stage === 'withdrawn' ? withdrawalMessages.already : withdrawalMessages.saved };
}
