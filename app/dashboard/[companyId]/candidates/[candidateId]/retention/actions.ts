'use server';
import { unstable_rethrow } from 'next/navigation';
import { readMatching,surnameMatcher } from '../../../../../../lib/candidate-search.ts';
import { companyAccess } from '../../../../../../lib/company-access';
import { checkPolicy,checkSubject,companyReadFailed,parseRules,parseSubject,parsePreview,revision,safeFailure,requestKey,unknownPolicy,unknownSubject,type RetentionState } from '../../../../../../lib/erasure-preview';
import { afterUnknown,retryRefused,writeRejected } from '../../../../../../lib/write-result.ts';
async function access(companyId:string,candidateId:string){
 const a=await companyAccess(companyId);
 if(a.company.owner_id!==a.user.id)throw Error('OWNER_ONLY');
 const candidate=await a.client.from('candidates').select('id').eq('company_id',companyId).eq('id',candidateId).maybeSingle();
 // 22P02 to błędny identyfikator, nie chwilowy błąd.
 if(candidate.error&&candidate.error.code!=='22P02')throw Error('READ_FAILED');
 if(!candidate.data)throw Error('UNAVAILABLE');return a.client;
}
const saveTemporary='Nic nie zapisano z powodu chwilowego błędu. Spróbuj ponownie.';
// Przekierowanie do logowania i notFound() to wyjątki Next.js, nie odmowa: idą dalej bez zmian (SC-010f, #888).
function refusal(error:unknown,companyId:string,temporary:string):RetentionState{
 unstable_rethrow(error);
 const failedRead=(error as Error).message==='READ_FAILED'||companyReadFailed(error,companyId);
 return {error:failedRead?temporary:'Ta czynność jest dostępna wyłącznie właścicielowi firmy.'};
}
// SC-010i (#1000): po wyniku nieznanym stan niesie `unknown` przez każdy kolejny nieudany wynik, aż do udanego zapisu.
function failures(state:RetentionState,unknown:string,check:string){
 const lost:RetentionState={error:unknown,unknown:true};
 const refused=(text:string)=>afterUnknown({unknown:state.unknown},text,check) as RetentionState;
 return {
  denied(error:unknown,companyId:string):RetentionState{
   const result=refusal(error,companyId,saveTemporary);if(!state.unknown)return result;
   // Osoba bez dostępu nie otworzy tego ekranu, więc dostaje samą odmowę bez rady, co sprawdzić.
   return result.error===saveTemporary?lost:{...result,unknown:true};
  },
  invalid:(error:unknown)=>refused((error as Error).message),
  // Odmowa to tylko znany kod, także PT4xx z funkcji w bazie i PGRST202 (brak funkcji); reszta mogła się zapisać.
  unsaved(error:{code?:string}|null):RetentionState{
   const missing=error?.code==='PGRST202';
   if(!missing&&!writeRejected(error)&&!/^PT4\d\d$/.test(error?.code??''))return lost;
   return refused(state.unknown&&!missing?retryRefused:safeFailure(error?.code));
  },
 };
}
export async function saveRetentionPolicy(companyId:string,candidateId:string,state:RetentionState,form:FormData):Promise<RetentionState>{
 const {denied,invalid,unsaved}=failures(state,unknownPolicy,checkPolicy);
 let client;try{client=await access(companyId,candidateId)}catch(e){return denied(e,companyId)}
 let rules,expected,key;try{rules=parseRules(form);expected=revision(form.get('revision'));key=requestKey(form)}catch(e){return invalid(e)}
 const result=await client.rpc('configure_candidate_retention_policy',{target_company:companyId,expected_revision:expected,policy_rules:rules,request_key:key});
 if(result.error||!result.data)return unsaved(result.error);
 return {saved:'Zapisano zasady przechowywania. Nie usunięto żadnych danych.',revision:expected+1};
}
export async function confirmSubject(companyId:string,candidateId:string,state:RetentionState,form:FormData):Promise<RetentionState>{
 const {denied,invalid,unsaved}=failures(state,unknownSubject,checkSubject);
 let client;try{client=await access(companyId,candidateId)}catch(e){return denied(e,companyId)}
 let ids,expected,key;try{ids=parseSubject(form,candidateId);expected=revision(form.get('revision'));key=requestKey(form)}catch(e){return invalid(e)}
 const result=await client.rpc('confirm_erasure_subject',{target_candidate:candidateId,candidate_ids:ids,expected_revision:expected,request_key:key});
 if(result.error||!result.data)return unsaved(result.error);
 return {saved:'Zapisano potwierdzenie tożsamości rekordów. Nie połączono ani nie usunięto danych.',revision:expected+1};
}
export async function previewErasure(companyId:string,candidateId:string,_state:RetentionState,form:FormData):Promise<RetentionState>{
 let client;try{client=await access(companyId,candidateId)}catch(e){return refusal(e,companyId,'Nie przygotowano podglądu z powodu chwilowego błędu. Spróbuj ponownie.')}
 const scope=String(form.get('scope_kind'));if(scope!=='candidate_record'&&scope!=='confirmed_subject')return {error:'Wybierz zakres podglądu.'};
 let resolutionId:string|undefined;
 if(scope==='confirmed_subject'){
  const result=await client.rpc('get_erasure_subject_resolution',{target_candidate:candidateId});
  if(result.error)return {error:safeFailure(result.error.code)};
  const r=result.data as {id?:string;owner_current?:boolean}|null;
  if(!r?.id||r.owner_current!==true)return {error:'Najpierw potwierdź rekordy tej samej osoby.'};resolutionId=r.id;
 }
 const result=await client.rpc('preview_candidate_erasure',{target_candidate:candidateId,scope_kind:scope,resolution_id:resolutionId});
 if(result.error)return {error:safeFailure(result.error.code)};
 try{return {preview:parsePreview(result.data)}}catch{return {error:'Podgląd jest niedostępny. Spróbuj ponownie później.'}}
}

export async function searchSubjectCandidates(companyId:string,candidateId:string,query:string,after:string|null){
 let client;try{client=await access(companyId,candidateId)}catch(e){unstable_rethrow(e);return {error:'Nie udało się sprawdzić uprawnień.',candidates:[],next:null}};
 if(typeof query!=='string'||query.length>100||(after!==null&&!/^[0-9a-f-]{36}$/i.test(after)))return {error:'Nieprawidłowe wyszukiwanie.',candidates:[],next:null};
 // SC-010l (#1101): nazwisko porównujemy tutaj, bo filtr PostgREST trafiłby do adresu zapytania, czyli do logów API bazy.
 const batch=query.trim()?1000:26;
 const read=await readMatching((last:string|null)=>{
  const q=client.from('candidates').select('id,first_name,last_name').eq('company_id',companyId);
  return (last?q.gt('id',last):q).order('id').limit(batch);
 },surnameMatcher(query),after,26);
 if(!read)return {error:'Nie udało się wczytać listy. Spróbuj ponownie.',candidates:[],next:null};
 const candidates=read.found.slice(0,25);
 return {candidates,next:read.found.length>25?candidates[24].id:null,error:undefined};
}
