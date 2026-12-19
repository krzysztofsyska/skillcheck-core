import Link from "next/link";

// SC-016n (R3 #276, O3): the same text for a missing page and for a page the viewer may not open,
// so the message never reveals whether a resource exists.
export default function NotFound() {
  return <main><section className="auth"><h1>Nie znaleziono strony</h1><p>Strona nie istnieje albo nie masz do niej dostępu.</p><Link href="/">Wróć na stronę główną</Link></section></main>;
}
