import type { Candidate } from "./supabase/database.types";

export const CANDIDATE_PAGE_SIZE = 25;
// Ten sam limit używa pole w przeglądarce i serwer, który sprawdza go przed każdym odczytem.
export const CANDIDATE_SEARCH_MAX_LENGTH = 254;
export type FoundCandidate = Pick<Candidate, "id" | "first_name" | "last_name" | "email">;
export type CandidateSearchResult = { text: string; page: number; count: number; total: number; rows: FoundCandidate[] };
export type CandidateSearchRefusal = { refused: string };

// Wartość z akcji serwera może być czymkolwiek, nie tylko tym, co pokazuje przeglądarka. Odmowa jest osobnym wynikiem:
// nie jest ani brakiem wyników, ani chwilowym błędem odczytu.
export function refuseCandidateSearchText(text: unknown): string | null {
  if (typeof text !== "string") return "Nie udało się odczytać wyszukiwanego tekstu. Wpisz go ponownie.";
  if (text.length > CANDIDATE_SEARCH_MAX_LENGTH) return `Wyszukiwany tekst może mieć najwyżej ${CANDIDATE_SEARCH_MAX_LENGTH} znaków. Wpisz krótszy fragment.`;
  return null;
}

// NFC: „ó” z pliku PDF bywa zapisane jako „o” i osobny znak akcentu.
const words = (text: string) => text.normalize("NFC").toLocaleLowerCase("pl").split(/\s+/).filter(Boolean);

// Każde wpisane słowo musi być fragmentem imienia, nazwiska albo e-maila, więc działa „Jan Kowalski” i „Kowalski Jan”.
// To zwykłe porównanie tekstu: znaki %, _, *, przecinek, nawiasy i cudzysłowy nie mają specjalnego znaczenia.
// Tekst dzielimy na słowa raz, przy tworzeniu dopasowania, a nie przy każdym kandydacie.
export function candidateMatcher(text: string): (candidate: Omit<FoundCandidate, "id">) => boolean {
  const wanted = words(text);
  return (candidate) => {
    const known = words(`${candidate.first_name} ${candidate.last_name} ${candidate.email ?? ""}`).join(" ");
    return wanted.every((word) => known.includes(word));
  };
}

// Początek nazwiska, porównywany tak samo jak wyżej. Pusty tekst pasuje do każdego.
export function surnameMatcher(text: string): (candidate: Pick<Candidate, "last_name">) => boolean {
  const wanted = words(text).join(" ");
  return (candidate) => words(candidate.last_name).join(" ").startsWith(wanted);
}

type Row = FoundCandidate & Pick<Candidate, "created_at">;
type ReadBatch<R> = (afterId: string | null) => PromiseLike<{ data: R[] | null; error: unknown }>;

// SC-005ba (#1089): szukany tekst to dane osobowe. Filtr PostgREST trafia do adresu zapytania, czyli do logów API bazy,
// dlatego czytamy kandydatów firmy partiami i porównujemy tutaj. Zwraca null, gdy któryś odczyt się nie uda.
// Zaczyna za rekordem `after` i kończy wcześniej, gdy ma już `enough` pasujących.
export async function readMatching<R extends { id: string }>(readBatch: ReadBatch<R>, matches: (row: R) => boolean, after: string | null = null, enough = Infinity): Promise<{ found: R[]; total: number } | null> {
  const found: R[] = [];
  let total = 0;
  // Do pustej partii, a nie do krótszej: limit wierszy API może być mniejszy niż partia.
  for (let last = after; found.length < enough;) {
    const { data, error } = await readBatch(last);
    if (error || !data) return null;
    if (!data.length) break;
    total += data.length;
    for (const row of data) if (matches(row)) found.push(row);
    last = data[data.length - 1].id;
  }
  return { found, total };
}

export async function findCandidates(readBatch: ReadBatch<Row>, text: string, requestedPage: number): Promise<CandidateSearchResult | null> {
  const read = await readMatching(readBatch, candidateMatcher(text));
  if (!read) return null;
  const { found, total } = read;
  // Kolejność jak na liście bez wyszukiwania: najnowsi pierwsi, potem id.
  found.sort((a, b) => (a.created_at === b.created_at ? (a.id < b.id ? -1 : 1) : a.created_at < b.created_at ? 1 : -1));
  const pages = Math.max(1, Math.ceil(found.length / CANDIDATE_PAGE_SIZE));
  const page = Number.isSafeInteger(requestedPage) ? Math.min(Math.max(requestedPage, 1), pages) : 1;
  const rows = found.slice((page - 1) * CANDIDATE_PAGE_SIZE, page * CANDIDATE_PAGE_SIZE)
    .map(({ id, first_name, last_name, email }) => ({ id, first_name, last_name, email }));
  return { text, page, count: found.length, total, rows };
}
