'use server';

import { createHash, randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { accessForSave, accessReadFailed } from '../../../../lib/action-access';
import { companyAccess } from '../../../../lib/company-access';
import {
  BRAND_ASSET_BUCKET, BRAND_ASSET_LIMITS, brandConfigFromForm, brandObjectPath, brandingEnabled, validateBrandAsset,
  type BrandAssetKind,
} from '../../../../lib/brand-config';
import { brandErrorStatus } from '../../../../lib/brand-server';
import { afterUnknown, retryRefused, writeRejected, type EditorState } from '../../../../lib/write-result';
import { messages } from './messages';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const field = (form: FormData, name: string) => { const v = form.get(name); return typeof v === 'string' ? v : ''; };

/** Wspólne sprawdzenie: funkcja włączona, poprawna firma, wywołujący jest
 * właścicielem. Baza sprawdza to samo ponownie (private.brand_require_owner). */
async function ownerContext(form: FormData) {
  const companyId = field(form, 'companyId');
  if (!brandingEnabled() || !uuid.test(companyId)) redirect('/dashboard');
  const access = await companyAccess(companyId);
  const back = backTo(companyId);
  if (access.user.id !== access.company.owner_id) back('forbidden');
  return { ...access, companyId, back };
}

const backTo = (companyId: string) => (status: string, extra = ''): never => {
  revalidatePath(`/dashboard/${companyId}`, 'layout');
  redirect(`/dashboard/${companyId}/marka?status=${encodeURIComponent(status)}${extra}`);
};

/** SC-020d: chwilowy błąd odczytu dostępu wraca na stronę marki zamiast zastąpić ją ekranem błędu.
 * Szkic (saveBrandDraft) obsługuje go sam, żeby wpisane wartości zostały w formularzu. */
async function ownerContextOrBack(form: FormData) {
  return await accessForSave(ownerContext(form)) ?? backTo(field(form, 'companyId'))('access_retry');
}

/** SC-020g (#1045): kod odmowy bazy albo wycofanej transakcji znaczy, że nic nie zapisano; po każdym innym błędzie
 * (zerwane połączenie, 5xx) zmiana może już być w bazie, więc właściciel dostaje status `unknown`. */
function writeStatus(error: { message: string; code?: string }, unknown: string) {
  const status = brandErrorStatus(error.message);
  if (status !== 'failed' || writeRejected(error) || /^(PT4\d\d|40001|40P01|PGRST202)$/.test(error.code ?? '')) return status;
  return unknown;
}

/** Odmowa wraca jako tekst, żeby wpisane wartości zostały w formularzu; udany zapis przekierowuje. */
export async function saveBrandDraft(state: EditorState, form: FormData): Promise<EditorState> {
  const context = await accessForSave(ownerContext(form));
  if (!context) return state.unknown ? { error: messages.draft_unknown, unknown: true } : { error: accessReadFailed };
  const { client, companyId, back } = context;
  const parsed = brandConfigFromForm(form);
  if (!parsed.ok) return afterUnknown(state, `${messages.invalid} ${parsed.error}`, messages.draft_unknown);
  const asset = (name: string) => { const v = field(form, name); return uuid.test(v) ? v : null; };
  const { error } = await client.rpc('brand_save_draft', {
    target_company: companyId, draft_config: parsed.value, logo: asset('logo'), favicon: asset('favicon'),
  });
  if (error) {
    const status = writeStatus(error, 'draft_unknown');
    if (status === 'draft_unknown') return { error: messages.draft_unknown, unknown: true };
    return afterUnknown(state, state.unknown && status === 'failed' ? retryRefused : messages[status], messages.draft_unknown);
  }
  return back('draft_saved');
}

/** SC-020f: odmowa polityki Storage → limit; odrzucenie samego pliku (413/415) → plik; reszta (timeout, połączenie, 429, 5xx) → chwilowy błąd. */
function storageRefusal(error: { message: string; status?: number; statusCode?: string }) {
  const code = error.statusCode ?? '';
  if (/row-level security|policy|403|unauthorized/i.test(`${error.message} ${code}`)) return 'asset_limit';
  if ([413, 415].includes(Number(error.status)) || code === '413' || code === '415') return 'asset_invalid';
  return 'asset_retry';
}

export async function uploadBrandAsset(form: FormData) {
  const { client, companyId, back } = await ownerContextOrBack(form);
  const kind = field(form, 'kind') as BrandAssetKind;
  const file = form.get('file');
  if (kind !== 'logo' && kind !== 'favicon') back('asset_invalid');
  if (!(file instanceof File) || file.size === 0) back('asset_invalid', `&message=${encodeURIComponent('Wybierz plik.')}`);
  const upload = file as File;
  if (upload.size > BRAND_ASSET_LIMITS[kind]) {
    back('asset_invalid', `&message=${encodeURIComponent(`Plik jest za duży (limit ${BRAND_ASSET_LIMITS[kind] / 1024} KB).`)}`);
  }
  const bytes = new Uint8Array(await upload.arrayBuffer());
  const checked = validateBrandAsset(bytes, kind);
  if (!checked.ok) back('asset_invalid', `&message=${encodeURIComponent(checked.error)}`);
  if (!checked.ok) return;
  const path = brandObjectPath(companyId, kind, randomUUID(), checked.value.extension);
  const stored = await client.storage.from(BRAND_ASSET_BUCKET).upload(path, bytes, {
    // Zawsze typ niewykonywalny: Storage nie serwuje stąd obrazu/SVG jako treści.
    contentType: 'application/octet-stream', upsert: false, cacheControl: '300',
  });
  // Właściciel jest już sprawdzony, więc odmowa polityki Storage oznacza w praktyce
  // limit 60 obiektów firmy w koszyku.
  if (stored.error) back(storageRefusal(stored.error));
  const { error } = await client.rpc('brand_register_asset', {
    target_company: companyId, asset_kind: kind, object_path: path, asset_mime: checked.value.mime,
    asset_size: bytes.length, asset_sha256: createHash('sha256').update(bytes).digest('hex'),
  });
  back(error ? writeStatus(error, 'asset_unknown') : 'asset_saved');
}

export async function publishBrandDraft(form: FormData) {
  const { client, companyId, back } = await ownerContextOrBack(form);
  const draftId = field(form, 'draftId');
  const updatedAt = field(form, 'draftUpdatedAt');
  if (!uuid.test(draftId) || !updatedAt || updatedAt.length > 64) back('draft_changed');
  const { error } = await client.rpc('brand_publish_draft', {
    target_company: companyId, expected_draft: draftId, expected_updated_at: updatedAt,
  });
  back(error ? writeStatus(error, 'publish_unknown') : 'published');
}

export async function rollbackBrand(form: FormData) {
  const { client, companyId, back } = await ownerContextOrBack(form);
  const versionId = field(form, 'versionId');
  if (!uuid.test(versionId)) back('version_unavailable');
  const { error } = await client.rpc('brand_rollback', { target_company: companyId, target_version: versionId });
  back(error ? writeStatus(error, 'rollback_unknown') : 'rolled_back');
}
