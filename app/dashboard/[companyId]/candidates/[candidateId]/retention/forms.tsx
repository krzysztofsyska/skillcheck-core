'use client';
import {ErasureAuthorization} from '../../../retention/forms';
import {useActionState,useState,useEffect,useRef} from 'react';
import {unstable_rethrow} from 'next/navigation';
import {saveRetentionPolicy,confirmSubject,previewErasure,searchSubjectCandidates} from './actions';
import {stableRequestKey,retentionClasses,retentionTriggers,blockerLabel,previewCountLabels,unknownPolicy,unknownSubject,type RetentionRule,type RetentionState} from '../../../../../../lib/erasure-preview';
import {polishDateTime} from '../../../../../../lib/polish-date-time';
function Status({state}:{state:RetentionState}){return <>{state.error&&<p role="alert">{state.error}</p>}{state.saved&&<p role="status">{state.saved}</p>}</>}
export function PolicyForm({companyId,candidateId,revision,rules,onSaved}:{companyId:string;candidateId:string;revision:number;rules:RetentionRule[];onSaved?:()=>void}){
 const [state,action,pending]=useKeyedAction(saveRetentionPolicy.bind(null,companyId,candidateId),unknownPolicy);
 useEffect(()=>{if(state.saved)onSaved?.()},[state,onSaved]);
 return <form action={action} onReset={event=>event.preventDefault()}><input type="hidden" name="request_key"/><h2>Zasady przechowywania</h2><p>Właściciel określa okresy dla swojej firmy. System nie proponuje domyślnych okresów prawnych. Niepełne zasady zostaną wskazane w podglądzie.</p><Status state={state}/><input type="hidden" name="revision" value={state.revision??revision}/>
 {Object.entries(retentionClasses).map(([key,label])=>{const rule=rules.find(r=>r.data_class===key);return <fieldset key={key}><legend>{label}</legend><label><input type="checkbox" name={`enabled_${key}`} defaultChecked={!!rule}/>Uwzględnij kategorię</label><label>Początek okresu<select name={`trigger_${key}`} defaultValue={rule?.trigger_event??''}><option value="">Wybierz zdarzenie</option>{Object.entries(retentionTriggers).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label><label>Okres przechowywania (dni)<input type="number" name={`duration_${key}`} min="1" max="999999" defaultValue={rule?.duration_days}/></label><label>Przegląd wstrzymania usunięcia co (dni)<input type="number" name={`hold_${key}`} min="1" max="999999" defaultValue={rule?.hold_review_days}/></label></fieldset>})}<button disabled={pending}>{pending?'Zapisywanie…':'Zapisz zasady'}</button></form>
}
type CandidateOption={id:string;first_name:string;last_name:string};
// SC-010m (#1126): „nikt nie pasuje”, „pasuje tylko bieżący rekord” i błąd odczytu to trzy różne teksty. Szukanie porównuje
// tylko początek nazwiska, więc brak wyniku nie dowodzi, że ta osoba nie ma innego rekordu.
function searchOutcome(rows:CandidateOption[],candidateId:string,query:string,later:boolean){
 if(rows.some(c=>c.id!==candidateId))return '';
 if(later)return 'Na tej stronie nie ma innych rekordów. Wcześniejsze strony pokażesz, szukając ponownie.';
 const text=query.trim();
 if(!text)return 'W tej firmie nie znaleziono innych rekordów kandydatów.';
 return `${rows.length?`Do „${text}” pasuje tylko bieżący rekord.`:`Nie znaleziono kandydata z nazwiskiem zaczynającym się od „${text}”.`} Szukanie nie sprawdza imion ani adresów e-mail, więc ta osoba może mieć inny rekord.`;
}
function useKeyedAction(serverAction:(state:RetentionState,form:FormData)=>Promise<RetentionState>,unknown:string){
 const previous=useRef<{payload:string;key:string}|null>(null);
 return useActionState(async(state:RetentionState,form:FormData)=>{
  previous.current=stableRequestKey(form,previous.current,()=>crypto.randomUUID());
  // Set on the actual FormData passed to the server, independent of DOM event ordering.
  form.set('request_key',previous.current.key);
  try{const result=await serverAction(state,form);return result.error?{...result,revision:result.revision??state.revision}:result}
  // Przekierowanie do logowania i „nie znaleziono” to nie utrata połączenia: obsługuje je Next.js (SC-010f, #888).
  catch(error){unstable_rethrow(error);return {revision:state.revision,error:`Nie otrzymano potwierdzenia zapisu. ${unknown}`,unknown:true as const}};
 },{} as RetentionState);
}
export function SubjectForm({companyId,candidateId,revision,candidates=[],selectedIds=[],onSaved}:{companyId:string;candidateId:string;revision:number;candidates?:CandidateOption[];selectedIds?:string[];onSaved?:()=>void}){
 const [filter,setFilter]=useState(''),[rows,setRows]=useState(candidates),[next,setNext]=useState<string|null>(null),[activeQuery,setActiveQuery]=useState('');
 const [selected,setSelected]=useState(()=>selectedIds.filter(id=>id!==candidateId));
 const [names,setNames]=useState<Record<string,string>>(()=>Object.fromEntries(candidates.map(c=>[c.id,`${c.first_name} ${c.last_name}`])));
 const [loading,setLoading]=useState(false),[listError,setListError]=useState(''),[outcome,setOutcome]=useState('');
 const [state,action,pending]=useKeyedAction(confirmSubject.bind(null,companyId,candidateId),unknownSubject);
 useEffect(()=>{if(state.saved)onSaved?.()},[state,onSaved]);
 // Nowe szukanie od razu kasuje poprzedni wynik; nieudana następna strona zostawia bieżącą, żeby można było ponowić.
 async function search(after:string|null){setLoading(true);setListError('');if(!after){setRows([]);setNext(null);setOutcome('');}try{const query=after?activeQuery:filter;const result=await searchSubjectCandidates(companyId,candidateId,query,after);if(result.error){setListError(result.error);return;}setRows(result.candidates);setNext(result.next);setActiveQuery(query);setOutcome(searchOutcome(result.candidates,candidateId,query,!!after));setNames(old=>({...old,...Object.fromEntries(result.candidates.map(c=>[c.id,`${c.first_name} ${c.last_name}`]))}));}catch{setListError('Nie udało się wczytać listy. Spróbuj ponownie.')}finally{setLoading(false)}}
 function details(id:string){return <a href={`/dashboard/${companyId}/candidates/${id}`} target="_blank" rel="noreferrer">Sprawdź rekord {id}</a>}
 return <form action={action} onReset={event=>event.preventDefault()}><h2>Zakres jednej osoby</h2><p>Bieżący rekord jest zawsze uwzględniony. Wybierz dodatkowe rekordy tylko po samodzielnym sprawdzeniu tożsamości. Zgodność nazwiska nie stanowi potwierdzenia.</p><Status state={state}/><input type="hidden" name="revision" value={state.revision??revision}/><input type="hidden" name="request_key"/>
 <h3>Wybrane dodatkowe rekordy ({selected.length})</h3><ul>{selected.map(id=><li key={id}><input type="hidden" name="candidate_ids" value={id}/>{names[id]??'Zapisany rekord'} — {details(id)} <button type="button" disabled={pending} onClick={()=>setSelected(ids=>ids.filter(v=>v!==id))}>Odznacz</button></li>)}</ul>
 <label>Wyszukaj po początku nazwiska<input type="search" value={filter} onChange={e=>setFilter(e.target.value)} maxLength={100}/></label><button type="button" disabled={loading} onClick={()=>search(null)}>Wyszukaj / pierwsza strona</button>{listError&&<p role="alert">{listError}</p>}
 {outcome&&<p role="status">{outcome}</p>}
 {rows.filter(c=>c.id!==candidateId).map(c=><div key={c.id}><label><input type="checkbox" checked={selected.includes(c.id)} disabled={pending||(!selected.includes(c.id)&&selected.length>=99)} onChange={e=>setSelected(ids=>e.target.checked?[...ids,c.id]:ids.filter(id=>id!==c.id))}/>{c.first_name} {c.last_name} — {c.id.slice(-12)}</label>{details(c.id)}</div>)}{next&&<button type="button" disabled={loading} onClick={()=>search(next)}>Następna strona</button>}
 <label><input type="checkbox" name="confirmed" required/>Potwierdzam, że wszystkie wybrane rekordy dotyczą tej samej osoby.</label><button disabled={pending}>{pending?'Zapisywanie…':'Potwierdź zakres osoby'}</button></form>
}
export function PreviewForm({companyId,candidateId}:{companyId:string;candidateId:string}){
 const [state,action,pending]=useActionState(previewErasure.bind(null,companyId,candidateId),{} as RetentionState);
 const p=state.preview;
 const [now,setNow]=useState(0);
 useEffect(()=>{setNow(Date.now());const timer=setInterval(()=>setNow(Date.now()),1000);return ()=>clearInterval(timer)},[]);
 return <section><h2>Podgląd zakresu danych</h2><p><strong>Podgląd nie usuwa danych i nie wstrzymuje kontaktu.</strong></p><form action={action} onReset={event=>event.preventDefault()}><Status state={state}/><label>Zakres<select name="scope_kind" defaultValue="candidate_record"><option value="candidate_record">Tylko bieżący rekord</option><option value="confirmed_subject">Wszystkie potwierdzone rekordy osoby</option></select></label><button disabled={pending}>{pending?'Sprawdzanie…':'Przygotuj podgląd'}</button></form>{p&&<div role="status"><h3>Wynik podglądu</h3>{now>=Date.parse(p.expires_at)&&<p role="alert">Podgląd wygasł. Przygotuj nowy podgląd.</p>}<p>Rekordy kandydatów: {p.candidate_count}. Wersja zasad: {p.policy_revision}.</p><p>Ważny do: {polishDateTime(p.expires_at)}. Po zmianie danych przygotuj nowy podgląd.</p><table><thead><tr><th>Kategoria</th><th>Liczba rekordów</th></tr></thead><tbody>{Object.entries(p.counts).map(([key,count])=><tr key={key}><td>{previewCountLabels[key]??retentionClasses[key as keyof typeof retentionClasses]??'Dodatkowe dane wymagające sprawdzenia'}</td><td>{count}</td></tr>)}</tbody></table><h3>Ograniczenia</h3><ul>{p.blockers.map((b,i)=><li key={i}>{blockerLabel(b)}</li>)}</ul></div>}</section>
}

export function RetentionWorkspace(props:{companyId:string;candidateId:string;policyRevision:number;rules:RetentionRule[];resolutionRevision:number;selectedIds:string[];candidates?:{id:string;first_name:string;last_name:string}[]}){
 const [version,setVersion]=useState(0);
 // Stable callback keeps successful saves from repeatedly invalidating a preview.
 const [invalidate]=useState(()=>()=>setVersion(v=>v+1));
 return <><PolicyForm {...props} revision={props.policyRevision} onSaved={invalidate}/><SubjectForm {...props} revision={props.resolutionRevision} onSaved={invalidate}/><PreviewForm key={version} companyId={props.companyId} candidateId={props.candidateId}/><ErasureAuthorization version={version} companyId={props.companyId} candidateId={props.candidateId}/></>;
}
