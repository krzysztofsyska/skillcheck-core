import Link from 'next/link';
import { notFound } from 'next/navigation';
import { companyAccess } from '../../../../../../../lib/company-access';
import { isUuid } from '../../../../../../../lib/screening-report';
import {
  applicationStatuses, finishedText, withdrawalEffects, withdrawalKept, withdrawalMessages, withdrawalStage,
} from '../../../../../../../lib/application-withdrawal';
import type { WithdrawalRoute } from './actions';
import { WithdrawalForm } from './form';

// R1 SC-014b: osobny krok potwierdzenia. Otwarcie tej strony niczego nie zapisuje.
export default async function Withdrawal({ params }: { params: Promise<WithdrawalRoute> }) {
  const { companyId, candidateId, applicationId } = await params;
  const { client, canEdit } = await companyAccess(companyId);
  if (!isUuid(candidateId) || !isUuid(applicationId)) notFound();
  const [candidate, application] = await Promise.all([
    client.from('candidates').select('first_name,last_name').eq('company_id', companyId).eq('id', candidateId).maybeSingle(),
    client.from('applications').select('id,recruitment_id,status').eq('company_id', companyId).eq('candidate_id', candidateId).eq('id', applicationId).maybeSingle(),
  ]);
  if (candidate.error || application.error) throw new Error('Nie udało się wczytać zgłoszenia.');
  if (!candidate.data || !application.data) notFound();
  const recruitment = await client.from('recruitments').select('name').eq('company_id', companyId).eq('id', application.data.recruitment_id).maybeSingle();
  if (recruitment.error) throw new Error('Nie udało się wczytać rekrutacji.');
  if (!recruitment.data) notFound();
  const { status } = application.data;
  const stage = withdrawalStage(status);
  return <main className="workspace"><section>
    <Link href={`/dashboard/${companyId}/candidates/${candidateId}`}>← {candidate.data.first_name} {candidate.data.last_name}</Link>
    <h1>Wycofanie z rekrutacji</h1>
    <p>Kandydat: <strong>{candidate.data.first_name} {candidate.data.last_name}</strong><br/>Rekrutacja: <strong>{recruitment.data.name}</strong><br/>Status: <strong>{applicationStatuses[status]}</strong></p>
    {stage === 'withdrawn' && <p role="status">{withdrawalMessages.already}</p>}
    {stage === 'finished' && <p role="status">{finishedText(status)}</p>}
    {stage === 'open' && !canEdit && <p role="status">{withdrawalMessages.readOnly}</p>}
    {stage === 'open' && canEdit && <>
      <p>Zapisz to tylko wtedy, gdy kandydat sam zrezygnował z tej rekrutacji. Co się stanie:</p>
      <ul>{withdrawalEffects.map(text => <li key={text}>{text}</li>)}</ul>
      <p className="notice">{withdrawalKept}</p>
      <WithdrawalForm route={{ companyId, candidateId, applicationId }}/>
    </>}
  </section></main>;
}
