'use server';
import {unstable_rethrow} from 'next/navigation';
import {companyAccess} from '../../../../lib/company-access';
import {companyReadFailed,requestKey,revision} from '../../../../lib/erasure-preview';
import {parseStatus,cancellationMessage,parseTicket,uuid,lifecycleFailure,checkAuthorize,checkCancel,unknownAuthorize,unknownCancel,type LifecycleState} from '../../../../lib/erasure-lifecycle';
import {afterUnknown,retryRefused,writeRejected} from '../../../../lib/write-result.ts';
async function owner(companyId:string){const a=await companyAccess(companyId);if(a.company.owner_id!==a.user.id)throw Error('OWNER_ONLY');return a.client;}
// Przekierowanie do logowania i notFound() to wyjątki Next.js, nie odmowa: idą dalej bez zmian (SC-010f, #888).
function refusal(error:unknown,companyId:string,temporary:string){
 unstable_rethrow(error);
 return {error:companyReadFailed(error,companyId)?temporary:'Ta czynność jest dostępna wyłącznie właścicielowi firmy.'};
}
const ticketTemporary='Nie przygotowano żądania z powodu chwilowego błędu. Nic nie usunięto. Spróbuj ponownie.';
export async function issueErasureTicket(companyId:string,candidateId:string,_state:LifecycleState,form:FormData):Promise<LifecycleState>{
 let client;try{client=await owner(companyId);uuid(candidateId)}catch(e){return refusal(e,companyId,ticketTemporary)}
 const scope=String(form.get('scope_kind'));if(scope!=='candidate_record'&&scope!=='confirmed_subject')return {error:'Wybierz zakres żądania.'};
 // Bind the route tenant before minting an authorization preview. Later actions operate on DB-owned requests.
 const candidate=await client.from('candidates').select('id').eq('company_id',companyId).eq('id',candidateId).maybeSingle();
 if(candidate.error&&candidate.error.code!=='22P02')return {error:ticketTemporary};
 if(!candidate.data)return {error:'Rekord jest niedostępny. Sprawdź listę żądań.'};
 let resolutionId:string|undefined;
 if(scope==='confirmed_subject'){
  const r=await client.rpc('get_erasure_subject_resolution',{target_candidate:candidateId});
  if(r.error)return {error:lifecycleFailure(r.error.code)};
  const resolution=r.data as {id?:string;owner_current?:boolean}|null;
  if(!resolution?.id||resolution.owner_current!==true)return {error:'Najpierw potwierdź rekordy tej samej osoby.'};resolutionId=resolution.id;
 }
 const result=await client.rpc('issue_candidate_erasure_preview',{target_candidate:candidateId,scope_kind:scope,resolution_id:resolutionId});
 if(result.error)return {error:lifecycleFailure(result.error.code)};
 try{return {ticket:parseTicket(result.data)}}catch{return {error:'Nie otrzymano poprawnego podglądu. Przygotuj go ponownie.'}}
}
const changeTemporary='Nic nie zmieniono z powodu chwilowego błędu. Spróbuj ponownie.';
// SC-010j (#1017): po wyniku nieznanym stan niesie `unknown` przez każdy kolejny nieudany wynik, aż do udanego zapisu.
function failures(state:LifecycleState,unknown:string,check:string){
 const lost:LifecycleState={error:unknown,unknown:true};
 const refused=(text:string)=>afterUnknown({unknown:state.unknown},text,check) as LifecycleState;
 return {
  refused,
  denied(error:unknown,companyId:string):LifecycleState{
   const result=refusal(error,companyId,changeTemporary);if(!state.unknown)return result;
   // Osoba bez dostępu nie otworzy tego ekranu, więc dostaje samą odmowę bez rady, co sprawdzić.
   return result.error===changeTemporary?lost:{...result,unknown:true};
  },
  // Odmowa to tylko znany kod, także PT4xx z funkcji w bazie i PGRST202 (brak funkcji); reszta mogła się zapisać.
  unsaved(error:{code?:string}|null):LifecycleState{
   const missing=error?.code==='PGRST202';
   if(!missing&&!writeRejected(error)&&!/^PT4\d\d$/.test(error?.code??''))return lost;
   return refused(state.unknown&&!missing?retryRefused:lifecycleFailure(error?.code));
  },
 };
}
export async function authorizeErasure(companyId:string,state:LifecycleState,form:FormData):Promise<LifecycleState>{
 const {refused,denied,unsaved}=failures(state,unknownAuthorize,checkAuthorize);
 let client;try{client=await owner(companyId)}catch(e){return denied(e,companyId)}
 if(form.get('confirmed')!=='on')return refused('Potwierdź zakres i wstrzymanie zmian.');
 let ticket,key;try{ticket=uuid(form.get('preview_ticket_id'));key=requestKey(form)}catch{return refused('Nieprawidłowe żądanie. Przygotuj nowy podgląd.')}
 const result=await client.rpc('request_candidate_erasure',{preview_ticket_id:ticket,request_key:key});
 if(result.error||!result.data)return unsaved(result.error);
 return {requestId:result.data,saved:'Zatwierdzono żądanie i wstrzymano zmiany danych. Nie wykonano usunięcia.'};
}
export async function cancelErasure(companyId:string,state:LifecycleState,form:FormData):Promise<LifecycleState>{
 const {refused,denied,unsaved}=failures(state,unknownCancel,checkCancel);
 let client;try{client=await owner(companyId)}catch(e){return denied(e,companyId)}
 if(form.get('confirmed')!=='on')return refused('Potwierdź anulowanie żądania.');
 let id,generation,key;try{id=uuid(form.get('request_id'));generation=revision(form.get('generation'));key=requestKey(form)}catch{return refused('Odśwież listę żądań i spróbuj ponownie.')}
 const result=await client.rpc('cancel_candidate_erasure',{target_request:id,expected_generation:generation,request_key:key});
 if(result.error||!result.data)return unsaved(result.error);
 const current=await client.rpc('get_erasure_status',{target_request:result.data});
 // Baza przyjęła wniosek, tylko jego stan jest nieznany: kolejna próba nie może twierdzić, że nic nie zmieniono.
 if(current.error)return {error:'Wniosek wysłano, ale nie udało się potwierdzić jego stanu. Dane mogą nadal być wstrzymane. Odśwież listę żądań.',unknown:true};
 try{return {requestId:result.data,saved:cancellationMessage(parseStatus(current.data))}}catch{return {error:'Nie udało się potwierdzić anulowania. Sprawdź status żądania.',unknown:true}};
}
