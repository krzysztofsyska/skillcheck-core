import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "../../lib/supabase/server";
import { isTemporaryAuthError } from "../../lib/auth-read-error.ts";
import { passwordNotice } from "../../lib/password-result.ts";
import { changePassword } from "../auth/actions";
import { SubmitButton } from "../components/submit-button";
import { SiteFooter } from "../components/marketing/site-footer";
export default async function ResetPassword({searchParams}:{searchParams:Promise<{message?:string;unknown?:string}>}) {
 const client=await createClient();
 const {data:{user},error:authError}=await client.auth.getUser();
 const {message,unknown}=await searchParams;
 // SC-005au (#1054): po nieznanym wyniku zmiany wszystkie komunikaty i ponowienia niosą unknown=1, tak jak ukryte pole.
 const pending=unknown==="1";
 // SC-005ah (#913): a plain link reloads the page; the shared error screen would only re-render the failed one.
 if(!user&&isTemporaryAuthError(authError)) return <><main><section className="auth"><h1>Ustaw nowe hasło</h1>
 <p role="alert" className="notice">{pending?passwordNotice("temporary",true):message==="temporary"?"Nie zmieniono hasła z powodu chwilowego błędu.":"Nie udało się sprawdzić logowania."} Spróbuj ponownie za chwilę.</p>
 <a href={pending?"/reset-password?message=temporary&unknown=1":message==="temporary"?"/reset-password?message=temporary":"/reset-password"}>Spróbuj ponownie</a></section></main><SiteFooter /></>;
 if(!user) redirect("/forgot-password?message=expired");
 return <><main><section className="auth"><h1>Ustaw nowe hasło</h1>
 {passwordNotice(message,pending)&&<p role="alert" className="notice">{passwordNotice(message,pending)}</p>}
 <form action={changePassword}>{pending&&<input type="hidden" name="unknown" value="1"/>}<label>Nowe hasło<input name="password" type="password" minLength={12} maxLength={256} required autoComplete="new-password"/></label><label>Powtórz hasło<input name="confirmation" type="password" minLength={12} maxLength={256} required autoComplete="new-password"/></label><SubmitButton>Zmień hasło</SubmitButton></form>
 <Link href="/dashboard">Wróć do panelu</Link></section></main><SiteFooter /></>;
}
