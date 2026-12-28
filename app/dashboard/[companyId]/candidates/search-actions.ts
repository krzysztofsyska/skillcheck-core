"use server";
import { accessForSave } from "../../../../lib/action-access";
import { findCandidates, type CandidateSearchResult } from "../../../../lib/candidate-search";
import { companyAccess } from "../../../../lib/company-access";

// Wynik null to chwilowy błąd odczytu. Tekstu wyszukiwania nie logujemy i nie dajemy do żadnego adresu.
export async function searchCandidates(companyId: string, text: string, page: number): Promise<CandidateSearchResult | null> {
  const access = await accessForSave(companyAccess(companyId));
  if (!access) return null;
  return findCandidates((afterId) => {
    const query = access.client.from("candidates").select("id,first_name,last_name,email,created_at").eq("company_id", companyId);
    return (afterId ? query.gt("id", afterId) : query).order("id").limit(1000);
  }, String(text).trim(), page);
}
