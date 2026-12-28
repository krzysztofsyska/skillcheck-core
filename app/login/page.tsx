import Link from "next/link";
import { login } from "../auth/actions";
import { SubmitButton } from "../components/submit-button";
import { LoginPassword } from "../components/login-password";
import { SiteFooter } from "../components/marketing/site-footer";
import { safeNextPath, withNext } from "../../lib/safe-next-path";
const messages: Record<string, string> = {
  invalid: "Podaj poprawny e-mail i hasło.",
  failed: "Nie udało się zalogować. Sprawdź dane i potwierdzenie adresu e-mail lub spróbuj ponownie za chwilę.",
  temporary: "Logowanie jest chwilowo niedostępne. Wpisane dane mogą być poprawne. Spróbuj ponownie za chwilę.",
  confirm: "Sprawdź skrzynkę i otwórz link potwierdzający w tej samej przeglądarce, w której tworzysz konto.",
  callback: "Nie udało się potwierdzić linku. Otwórz go w przeglądarce, w której rozpoczęto operację. Jeśli adres e-mail został już potwierdzony, zaloguj się hasłem. Dla wygasłego linku odzyskiwania hasła zamów nową wiadomość.",
  "link-temporary": "Usługa logowania chwilowo nie odpowiada. Adres e-mail mógł już zostać potwierdzony. Spróbuj za chwilę zalogować się hasłem. Jeśli link służył do zmiany hasła, zamów nową wiadomość.",
};
export default async function Login({ searchParams }: { searchParams: Promise<{ message?: string; next?: string }> }) {
  const { message, next: nextParam } = await searchParams;
  const next = safeNextPath(nextParam);
  // Powrót na ekran firmy dotyczy logowania; nowe konto nie ma do tej firmy dostępu.
  const registerNext = next?.startsWith("/dashboard/") ? null : next;
  return <><main><section className="auth"><Link href="/" className="eyebrow">SKILLCHECK</Link><h1>Witaj ponownie</h1>
    <p>Zaloguj się do swojej firmy.</p>
    {message && messages[message] && <p role="status" className="notice">{messages[message]}</p>}
    <form action={login}>
      {next && <input type="hidden" name="next" value={next} />}
      <label>E-mail<input name="email" type="email" autoComplete="email" required maxLength={254} /></label>
      <LoginPassword />
      <SubmitButton>Zaloguj się</SubmitButton>
    </form><p><Link href="/forgot-password">Nie pamiętasz hasła?</Link></p><p>Nie masz konta? <Link href={withNext("/register", registerNext)}>Utwórz konto</Link></p>
  </section></main><SiteFooter /></>;
}
