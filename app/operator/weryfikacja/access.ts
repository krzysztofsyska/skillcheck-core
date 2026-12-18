import 'server-only';
import { notFound } from 'next/navigation';
import { operatorMfaPreviewEnabled } from '../../../lib/operator-mfa';
import { activeOperator, operatorAssurance } from '../sales/access';

export async function operatorMfaAccess() {
  if (!operatorMfaPreviewEnabled()) notFound();
  const access = await activeOperator();
  return { client: access.client, state: await operatorAssurance(access) };
}
