// Server-action bodies for the bulk CV flow, with their collaborators injected so tests can run the
// real code on a fake client. The 'use server' wrappers in bulk/actions.ts bind the real dependencies;
// nothing here changes the product contract.
import { bulkIntakeBlocked, bulkBatchRouteMatches, validateBatchFiles, verifyBulkRegistration, type BulkFileMeta } from './cv-bulk.ts';
import { batchUnknown } from './cv-bulk-close.ts';
import { loadCurrentRanking, withClosedNotice, withGroupCurrency } from './preselection-currency.ts';
import { retryRefused, writeRejected } from './write-result.ts';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Client = any;
export type BulkActionDeps = {
  access: (companyId: string) => Promise<{ client: Client; canEdit: boolean }>;
  pump: (client: Client, batchId: string) => Promise<unknown>;
  aiEnabled: () => boolean;
};

// SC-005at (#1044): a refusal is a code from writeRejected, PT4xx, a rolled-back transaction or a function missing from
// the API. After any other error the batch may exist with its package slots reserved.
const createRefused = (code?: string) => writeRejected({ code }) || /^(PT4\d\d|40001|40P01|PGRST202)$/.test(code ?? '');

/** unknown: this or an earlier attempt with the same request key may have created the batch. */
export type CreatedBatch = { error?: string; unknown?: true; batchId?: string; reserved?: number; overLimit?: number; items?: { id: string; position: number }[] };

/** Reserves package slots and registers the file list; uploads follow file by file.
 * earlierUnknown: an earlier attempt with this request key ended with an unknown result. */
export async function createBulkBatchCore(deps: BulkActionDeps, companyId: string, recruitmentId: string, requestKey: string, files: BulkFileMeta[], earlierUnknown = false): Promise<CreatedBatch> {
  // After an unknown result no message may say that nothing was created or ask for a refresh.
  const failed = (first: string, later = first): CreatedBatch => earlierUnknown
    ? { error: `${later} ${batchUnknown}`.trim(), unknown: true } : { error: first };
  const { client, canEdit } = await deps.access(companyId);
  if (!canEdit) return failed('Masz dostęp tylko do odczytu.');
  // Without AI analysis queued files never start and their package slots would stay held.
  const blocked = bulkIntakeBlocked(deps.aiEnabled());
  if (blocked) return failed(blocked, 'Analiza AI jest teraz wyłączona, więc nie można wgrać paczki CV.');
  if (!uuid.test(recruitmentId) || !uuid.test(requestKey)) return failed('Odśwież stronę i spróbuj ponownie.', '');
  // Bind the URL company to the recruitment before the RPC reserves package credits.
  // A recruiter can edit more than one company, so membership alone is insufficient.
  const recruitment = await client.from('recruitments').select('id')
    .eq('id', recruitmentId).eq('company_id', companyId).maybeSingle();
  // SC-005w (#837): nieudany odczyt bazy to nie to samo co brak danych lub dostępu.
  if (recruitment.error) return failed('Nie utworzono paczki z powodu chwilowego błędu. Spróbuj ponownie.', '');
  if (!recruitment.data) return failed('Nie znaleziono rekrutacji w tej firmie.');
  let checked;
  try { checked = validateBatchFiles(files); } catch (error) { return failed((error as Error).message); }
  const created = await client.rpc('cv_bulk_create_batch', { target_recruitment: recruitmentId, request_key: requestKey, files: checked });
  if (created.error) {
    if (created.error.message === 'cv_bulk_recruitment_closed') {
      return failed('Rekrutacja jest wstrzymana lub zamknięta albo stanowisko jest w archiwum.');
    }
    return createRefused(created.error.code)
      ? failed('Nie udało się utworzyć paczki. Odśwież stronę i spróbuj ponownie.', retryRefused)
      : { error: batchUnknown, unknown: true };
  }
  const notPrepared: CreatedBatch = { error: 'Nie udało się przygotować wysyłania. Spróbuj ponownie — paczka zostanie wznowiona.', unknown: true };
  // Never use an unverified RPC identifier to read another record or begin uploads.
  const createdId = (created.data && typeof created.data === 'object' && !Array.isArray(created.data))
    ? (created.data as { batch_id?: unknown }).batch_id : null;
  if (typeof createdId !== 'string' || !uuid.test(createdId)) {
    return notPrepared;
  }
  const status = await client.rpc('cv_bulk_batch_status', { target_batch: createdId });
  // A partial/mismatched read must not cause the uploader to skip items and close held slots.
  // The same request key lets a retry safely resume the registered batch.
  const verified = !status.error && verifyBulkRegistration(created.data, status.data, recruitmentId, checked);
  if (!verified) return notPrepared;
  return verified;
}

/** Ends uploading; unsent files give their package slots back. */
export async function closeBulkUploadCore(deps: BulkActionDeps, companyId: string, recruitmentId: string, batchId: string) {
  const { client, canEdit } = await deps.access(companyId);
  if (!canEdit || !uuid.test(recruitmentId) || !uuid.test(batchId)) return { error: 'Brak dostępu.' };
  // A batch from another company must not be closed through this company's URL.
  const status = await client.rpc('cv_bulk_batch_status', { target_batch: batchId });
  // cv_bulk_batch_status reports a missing batch or no access as an error with one of these codes.
  const notClosed = 'Nie zamknięto wysyłania z powodu chwilowego błędu. Spróbuj ponownie.';
  if (status.error && !['PT404', '42501'].includes(status.error.code)) return { error: notClosed };
  if (status.error || !bulkBatchRouteMatches(status.data, batchId, recruitmentId)) return { error: 'Brak dostępu.' };
  const recruitment = await client.from('recruitments').select('id')
    .eq('id', recruitmentId).eq('company_id', companyId).maybeSingle();
  if (recruitment.error) return { error: notClosed };
  if (!recruitment.data) return { error: 'Brak dostępu.' };
  const result = await client.rpc('cv_bulk_close_upload', { target_batch: batchId });
  // SQL returns the non-negative count of released slots. A null or malformed
  // successful RPC response is not proof that uploading was closed.
  if (result.error || !Number.isInteger(result.data) || (result.data as number) < 0) {
    return { error: 'Nie udało się zamknąć wysyłania.' };
  }
  try { await deps.pump(client, batchId); } catch { /* the progress page pumps again */ }
  return { released: result.data as number };
}

/** Progress page heartbeat: advances the queue (recruiters only) and returns the status. */
export async function bulkProgressCore(deps: BulkActionDeps, companyId: string, recruitmentId: string, batchId: string) {
  const { client, canEdit } = await deps.access(companyId);
  if (!uuid.test(recruitmentId) || !uuid.test(batchId)) return null;
  const recruitment = await client.from('recruitments').select('id,position_id,status')
    .eq('id', recruitmentId).eq('company_id', companyId).maybeSingle();
  if (recruitment.error || !recruitment.data) return null;
  // Verify batch ownership before the pump, not only when rendering its result.
  const before = await client.rpc('cv_bulk_batch_status', { target_batch: batchId });
  if (before.error || !bulkBatchRouteMatches(before.data, batchId, recruitmentId)) return null;
  if (canEdit) { try { await deps.pump(client, batchId); } catch { /* status below still shows the state */ } }
  const status = canEdit ? await client.rpc('cv_bulk_batch_status', { target_batch: batchId }) : before;
  if (status.error || !bulkBatchRouteMatches(status.data, batchId, recruitmentId)) return null;
  const data = status.data as { batch: { recruitment_id: string }; items: { application_id: string | null; group_key: unknown; group_analysis_id?: unknown }[] };
  const ranking = data.items.some(i => i.group_key) ? await loadCurrentRanking(client, data.batch.recruitment_id) : null;
  // A failed status read is a failed refresh: the page keeps the last result and says so.
  try { return { ...data, items: await withClosedNotice(client, companyId, recruitment.data, withGroupCurrency(data.items, ranking)) }; }
  catch { return null; }
}

