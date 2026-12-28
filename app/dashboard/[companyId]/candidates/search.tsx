"use client";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { startTransition, useActionState, useState, type ReactNode } from "react";
import { SubmitButton } from "../../../components/submit-button";
import { CANDIDATE_PAGE_SIZE, type CandidateSearchResult } from "../../../../lib/candidate-search";
import { searchCandidates } from "./search-actions";

type SearchState = { result?: CandidateSearchResult; failed?: boolean };

// SC-005ba (#1089): wyniki i ich strony żyją tylko w stanie tego ekranu, bo szukany tekst nie może trafić do adresu.
// `children` to zwykła lista ze stronami, widoczna, gdy niczego nie szukamy.
export function CandidateSearch({companyId,children}: {companyId:string;children:ReactNode}) {
  const [text,setText] = useState('');
  const [{result,failed},search,pending] = useActionState(async (previous:SearchState,{text,page}:{text:string;page:number}):Promise<SearchState> => {
    if(!text.trim()) return {};
    try {
      const found = await searchCandidates(companyId,text,page);
      if(found) return {result:found};
    } catch(error) { unstable_rethrow(error); }
    return {result:previous.result,failed:true};
  },{});
  const go = (text:string,page:number) => startTransition(() => search({text,page}));
  return <>
    <form role="search" action={() => search({text,page:1})} onReset={event => event.preventDefault()}>
      <label>Szukaj kandydata<input type="search" autoComplete="off" maxLength={254} value={text} onChange={e=>setText(e.target.value)} aria-describedby="candidate-search-hint"/><small id="candidate-search-hint">Wpisz część imienia, nazwiska lub adresu e-mail.</small></label>
      <div className="actions"><SubmitButton>Szukaj</SubmitButton>{result && <button type="button" disabled={pending} onClick={()=>{setText('');go('',1);}}>Pokaż wszystkich</button>}</div>
    </form>
    {failed && <p role="alert">Nie udało się wyszukać kandydatów z powodu chwilowego błędu. Lista poniżej się nie zmieniła. Spróbuj ponownie.</p>}
    {result ? <>
      <p role="status">{result.total===0 ? 'W tej firmie nie ma jeszcze żadnych kandydatów.' : result.count===0 ? `Nikt nie pasuje do wyszukiwania „${result.text}”. Sprawdź pisownię albo wpisz krótszy fragment.` : `Wyniki wyszukiwania „${result.text}”. Liczba znalezionych kandydatów: ${result.count}`}</p>
      {result.rows.length>0 && <ul className="companies">{result.rows.map(c=><li key={c.id}><Link href={`/dashboard/${companyId}/candidates/${c.id}`}>{c.first_name} {c.last_name}</Link><p>{c.email}</p></li>)}</ul>}
      {result.count>CANDIDATE_PAGE_SIZE && <nav aria-label="Strony wyników wyszukiwania" className="actions">{result.page>1 && <button type="button" disabled={pending} onClick={()=>go(result.text,result.page-1)}>← Poprzednia</button>}<span>Strona {result.page} z {Math.ceil(result.count/CANDIDATE_PAGE_SIZE)}</span>{result.page*CANDIDATE_PAGE_SIZE<result.count && <button type="button" disabled={pending} onClick={()=>go(result.text,result.page+1)}>Następna →</button>}</nav>}
    </> : children}
  </>;
}
