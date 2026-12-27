import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { throwIfTemporaryAuthError } from "./auth-read-error.ts";
import { RETURN_PATH_HEADER, companyLoginPath } from "./login-return.ts";
import { createClient } from "./supabase/server";

// Bez sesji: logowanie, które po sukcesie wraca na otwarty ekran firmy (albo zwykłe, gdy adresu nie ma).
export async function redirectToLogin(companyId: string): Promise<never> {
  let returnPath: string | null = null;
  try { returnPath = (await headers()).get(RETURN_PATH_HEADER); } catch { /* bez nagłówków żądania: zwykłe logowanie */ }
  redirect(companyLoginPath(companyId, returnPath));
}

export async function companyAccess(companyId: string) {
  const client = await createClient();
  const { data: { user }, error: authError } = await client.auth.getUser();
  if (!user) throwIfTemporaryAuthError(authError);
  if (!user) return redirectToLogin(companyId);
  if (!/^[0-9a-f-]{36}$/i.test(companyId)) notFound();
  const { data: company, error } = await client.from("companies").select("*").eq("id", companyId).maybeSingle();
  if (error) throw new Error("Nie udało się wczytać firmy.");
  if (!company) notFound();
  const { data: membership, error: memberError } = await client.from("company_members").select("role").eq("company_id", companyId).eq("user_id", user.id).maybeSingle();
  if (memberError) throw new Error("Nie udało się sprawdzić uprawnień.");
  return { client, company, user, canEdit: company.owner_id === user.id || membership?.role === "recruiter" };
}
