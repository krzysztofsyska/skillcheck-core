import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "../../lib/supabase/server";
import { isTemporaryAuthError } from "../../lib/auth-read-error.ts";
import { changePassword } from "../auth/actions";
import { SubmitButton } from "../components/submit-button";
import { SiteFooter } from "../components/marketing/site-footer";
export default async function ResetPassword({searchParams}:{searchParams:Promise<{message?:string}>}) {
 const client=await createClient();
 const {data:{user},error:authError}=await client.auth.getUser();
 const {message}=await searchParams;
 // SC-005ah (#913): a plain link reloads the page; the shared error screen would only re-render the failed one.
 if(!user&&isTemporaryAuthError(authError)) return <><main><section className="auth"><h1>Ustaw nowe hasło</h1>
 <p role="alert" className="notice">{message==="temporary"?"Nie zmieniono hasła z powodu chwilowego błędu.":"Nie udało się sprawdzić logowania."} Spróbuj ponownie za chwilę.</p>
 <a href={message==="temporary"?"/reset-password?message=temporary":"/reset-password"}>Spróbuj ponownie</a></section></main><SiteFooter /></>;
 if(!user) redirect("/forgot-password?message=expired");
 return <><main><section className="auth"><h1>Ustaw nowe hasło</h1>
 {message&&<p role="alert" className="notice">{message==="temporary"?"Nie zmieniono hasła z powodu chwilowego błędu. Wpisz nowe hasło jeszcze raz.":"Nie udało się zmienić hasła. Wpisz co najmniej 12 znaków i takie samo hasło w obu polach."}</p>}
 <form action={changePassword}><label>Nowe hasło<input name="password" type="password" minLength={12} maxLength={256} required autoComplete="new-password"/></label><label>Powtórz hasło<input name="confirmation" type="password" minLength={12} maxLength={256} required autoComplete="new-password"/></label><SubmitButton>Zmień hasło</SubmitButton></form>
 <Link href="/dashboard">Wróć do panelu</Link></section></main><SiteFooter /></>;
}
