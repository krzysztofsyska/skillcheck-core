import { redirect } from "next/navigation";
import { createClient } from "../../lib/supabase/server";
import { isTemporaryAuthError, throwIfTemporaryAuthError } from "../../lib/auth-read-error.ts";
import { createCompany, logout } from "../auth/actions";
import { SubmitButton } from "../components/submit-button";
import { nextRedirectTarget, safeNextPath, withNext } from "../../lib/safe-next-path";
export default async function Onboarding({ searchParams }: { searchParams: Promise<{ message?: string; next?: string }> }) {
  const client = await createClient();
  const { data: { user }, error: authError } = await client.auth.getUser();
  const { message, next: nextParam } = await searchParams;
  const next = safeNextPath(nextParam);
  // SC-005ah (#913): after createCompany hit a temporary error, a page that fails the same way still says nothing was saved.
  if (!user && message === "temporary" && isTemporaryAuthError(authError)) return <main><section className="auth"><p className="eyebrow">SKILLCHECK</p><h1>Twoja firma</h1>
    <p role="alert" className="notice">Nie zapisano firmy z powodu chwilowego błędu. Spróbuj ponownie za chwilę.</p>
    <a href={withNext("/onboarding?message=temporary", next)}>Spróbuj ponownie</a>
  </section></main>;
  if (!user) throwIfTemporaryAuthError(authError);
  if (!user) redirect("/login");
  const { data, error } = await client.from("companies").select("id").limit(1);
  if (error) throw new Error("Nie udało się odczytać firm. Spróbuj ponownie.");
  // An existing company means the pending purchase path can resolve it already.
  // Re-validated on the way into redirect(); "/onboarding" itself would loop.
  if (data.length) redirect(next && !next.startsWith("/onboarding") ? nextRedirectTarget(next, "/dashboard") : "/dashboard");
  return <main><section className="auth"><p className="eyebrow">SKILLCHECK</p><h1>Twoja firma</h1>
    <p>Podaj nazwę firmy, dla której prowadzisz rekrutacje.</p>
    {message && <p role="alert" className="notice">{message === "temporary" ? "Nie zapisano firmy z powodu chwilowego błędu. Wpisz nazwę jeszcze raz." : message === "unknown" ? "Nie wiemy, czy firma została zapisana. Wpisz nazwę i wyślij formularz jeszcze raz. Jeśli firma już istnieje, otworzymy ją i nie powstanie druga." : "Nie udało się zapisać firmy. Sprawdź nazwę i spróbuj ponownie."}</p>}
    <form action={createCompany}>{next && <input type="hidden" name="next" value={next} />}<label>Nazwa firmy<input name="name" autoComplete="organization" required maxLength={200} /></label><SubmitButton>Utwórz firmę</SubmitButton></form>
    <form action={logout}><SubmitButton>Wyloguj się</SubmitButton></form>
  </section></main>;
}
