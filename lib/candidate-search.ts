import type { Candidate } from "./supabase/database.types";

export const CANDIDATE_PAGE_SIZE = 25;
export type FoundCandidate = Pick<Candidate, "id" | "first_name" | "last_name" | "email">;
export type CandidateSearchResult = { text: string; page: number; count: number; total: number; rows: FoundCandidate[] };

// NFC: „ó” z pliku PDF bywa zapisane jako „o” i osobny znak akcentu.
const words = (text: string) => text.normalize("NFC").toLocaleLowerCase("pl").split(/\s+/).filter(Boolean);

// Każde wpisane słowo musi być fragmentem imienia, nazwiska albo e-maila, więc działa „Jan Kowalski” i „Kowalski Jan”.
// To zwykłe porównanie tekstu: znaki %, _, *, przecinek, nawiasy i cudzysłowy nie mają specjalnego znaczenia.
export function candidateMatches(candidate: Omit<FoundCandidate, "id">, text: string): boolean {
  const known = words(`${candidate.first_name} ${candidate.last_name} ${candidate.email ?? ""}`).join(" ");
  return words(text).every((word) => known.includes(word));
}

type Row = FoundCandidate & Pick<Candidate, "created_at">;
type ReadBatch = (afterId: string | null) => PromiseLike<{ data: Row[] | null; error: unknown }>;

// SC-005ba (#1089): szukany tekst to dane osobowe. Filtr PostgREST trafia do adresu zapytania, czyli do logów API bazy,
// dlatego czytamy kandydatów firmy partiami i porównujemy tutaj. Zwraca null, gdy któryś odczyt się nie uda.
export async function findCandidates(readBatch: ReadBatch, text: string, requestedPage: number): Promise<CandidateSearchResult | null> {
  const found: Row[] = [];
  let total = 0;
  // Do pustej partii, a nie do krótszej: limit wierszy API może być mniejszy niż partia.
  for (let last: string | null = null; ;) {
    const { data, error } = await readBatch(last);
    if (error || !data) return null;
    if (!data.length) break;
    total += data.length;
    for (const row of data) if (candidateMatches(row, text)) found.push(row);
    last = data[data.length - 1].id;
  }
  // Kolejność jak na liście bez wyszukiwania: najnowsi pierwsi, potem id.
  found.sort((a, b) => (a.created_at === b.created_at ? (a.id < b.id ? -1 : 1) : a.created_at < b.created_at ? 1 : -1));
  const pages = Math.max(1, Math.ceil(found.length / CANDIDATE_PAGE_SIZE));
  const page = Number.isSafeInteger(requestedPage) ? Math.min(Math.max(requestedPage, 1), pages) : 1;
  const rows = found.slice((page - 1) * CANDIDATE_PAGE_SIZE, page * CANDIDATE_PAGE_SIZE)
    .map(({ id, first_name, last_name, email }) => ({ id, first_name, last_name, email }));
  return { text, page, count: found.length, total, rows };
}
