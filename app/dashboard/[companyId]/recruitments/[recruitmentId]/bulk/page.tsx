import Link from 'next/link';
import { notFound } from 'next/navigation';
import { companyAccess } from '../../../../../../lib/company-access';
import { BULK_MAX_FILES, BULK_MAX_FILE_BYTES, bulkIntakeBlocked } from '../../../../../../lib/cv-bulk';
import { screeningAiUserEnabled } from '../../../../../../lib/screening-dispatch';
import { polishDateTime } from '../../../../../../lib/polish-date-time';
import { BulkUploader } from './uploader';

export const dynamic = 'force-dynamic';

export default async function BulkUploadPage({ params }: { params: Promise<{ companyId: string; recruitmentId: string }> }) {
  const { companyId, recruitmentId } = await params;
  const { client, canEdit } = await companyAccess(companyId);
  const { data: recruitment, error } = await client.from('recruitments').select('id,name,status,position_id').eq('company_id', companyId).eq('id', recruitmentId).maybeSingle();
  if (error) throw new Error('Nie udało się wczytać rekrutacji.');
  if (!recruitment) notFound();
  const { data: position, error: positionError } = await client.from('positions').select('id,status').eq('company_id', companyId).eq('id', recruitment.position_id).maybeSingle();
  if (positionError) throw new Error('Nie udało się wczytać stanowiska.');
  if (!position) notFound();
  const balance = await client.rpc('sc19_get_balance', { target_company: companyId });
  // No row = a company without a package yet (a real 0); lack of access is an error (42501), never an empty answer.
  const available = balance.error || !balance.data ? null : (balance.data[0]?.available ?? 0);
  const batches = await client.rpc('cv_bulk_recruitment_batches', { target_recruitment: recruitmentId });
  const batchesFailed = Boolean(batches.error) || !batches.data;
  const list = (batchesFailed ? [] : batches.data) as { id: string; status: string; declared_files: number; done: number; errors: number; pending: number; created_at: string }[];
  const back = `/dashboard/${companyId}/recruitments/${recruitmentId}`;
  const blocked = bulkIntakeBlocked(screeningAiUserEnabled());
  return <main className="workspace"><section>
    <Link href={back}>← {recruitment.name}</Link>
    <h1>Wgraj wiele CV</h1>
    {!canEdit ? <p>Masz dostęp tylko do odczytu.</p> : !['draft', 'open'].includes(recruitment.status)
      ? <p role="alert">Rekrutacja jest wstrzymana lub zamknięta — nie można dodawać CV.</p>
      : position.status === 'archived' ? <p role="alert">Stanowisko jest zarchiwizowane — nie można dodawać CV.</p>
      : blocked ? <p role="alert">{blocked}</p>
      : available === null ? <p role="alert">Nie udało się odczytać stanu pakietu, więc nie można teraz wgrać CV — odśwież stronę.</p>
      : <BulkUploader companyId={companyId} recruitmentId={recruitmentId} recruitmentName={recruitment.name} available={available}
          maxFiles={BULK_MAX_FILES} maxFileBytes={BULK_MAX_FILE_BYTES} billingHref={`/dashboard/${companyId}/billing`} />}
    <h2>Wcześniejsze paczki</h2>
    {batchesFailed ? <p role="alert">Nie udało się wczytać wcześniejszych paczek — odśwież stronę.</p> : list.length ? <ul>{list.map(b => <li key={b.id}><Link href={`${back}/bulk/${b.id}`}>
      Paczka z {polishDateTime(b.created_at)}</Link> — plików: {b.declared_files}, gotowe: {b.done}, błędy: {b.errors}, w toku: {b.pending}
      {b.status === 'completed' ? ' · zakończona' : ''}</li>)}</ul> : <p>Brak paczek w tej rekrutacji.</p>}
  </section></main>;
}
