'use server';
import {unstable_rethrow} from 'next/navigation';
import {companyAccess} from '../../../../lib/company-access';
import {companyReadFailed,revision,requestKey} from '../../../../lib/erasure-preview';
import {uuid} from '../../../../lib/erasure-lifecycle';
import {delegationInput,schedulerFailure,checkConfigure,checkRevoke,unknownConfigure,unknownRevoke,type SchedulerActionState} from '../../../../lib/retention-scheduler';
import {afterUnknown,retryRefused,writeRejected} from '../../../../lib/write-result.ts';
async function owner(companyId:string){const a=await companyAccess(companyId);if(a.company.owner_id!==a.user.id)throw Error('OWNER_ONLY');return a.client;}
// Przekierowanie do logowania i notFound() to wyjątki Next.js, nie odmowa: idą dalej bez zmian (SC-010f, #888).
function refusal(error:unknown,companyId:string,temporary:string){
 unstable_rethrow(error);
 return {error:companyReadFailed(error,companyId)?temporary:'Ta czynność jest dostępna wyłącznie właścicielowi firmy.'};
}
const changeTemporary='Nic nie zmieniono z powodu chwilowego błędu. Spróbuj ponownie.';
// SC-010k (#1030): po wyniku nieznanym stan niesie `unknown` przez każdy kolejny nieudany wynik, aż do udanego zapisu
// (jak zatwierdzenie i anulowanie żądania w actions.ts, SC-010j).
function failures(state:SchedulerActionState,unknown:string,check:string){
 const lost:SchedulerActionState={error:unknown,unknown:true};
 const refused=(text:string)=>afterUnknown({unknown:state.unknown},text,check) as SchedulerActionState;
 return {
  lost,refused,
  denied(error:unknown,companyId:string):SchedulerActionState{
   const result=refusal(error,companyId,changeTemporary);if(!state.unknown)return result;
   // Osoba bez dostępu nie otworzy tego ekranu, więc dostaje samą odmowę bez rady, co sprawdzić.
   return result.error===changeTemporary?lost:{...result,unknown:true};
  },
  // Odmowa to tylko znany kod: także PT4xx z funkcji w bazie, wycofana transakcja i PGRST202 (brak funkcji).
  unsaved(error:{code?:string}):SchedulerActionState{
   const missing=error.code==='PGRST202';
   if(!missing&&!writeRejected(error)&&!/^(PT4\d\d|40001|40P01)$/.test(error.code??''))return lost;
   return refused(state.unknown&&!missing?retryRefused:schedulerFailure(error.code));
  },
 };
}
export async function configureSchedule(companyId:string,state:SchedulerActionState,form:FormData):Promise<SchedulerActionState>{
 const {lost,refused,denied,unsaved}=failures(state,unknownConfigure,checkConfigure);
 let client;try{client=await owner(companyId)}catch(e){return denied(e,companyId)}
 let input;try{input=delegationInput(form)}catch(e){return refused(e instanceof Error?e.message:'Sprawdź formularz.')}
 const result=await client.rpc('configure_retention_schedule',{target_company:companyId,expected_revision:input.expected_revision,policy_revision:input.policy_revision,execution_mode:input.execution_mode,max_batch:input.max_batch,request_key:input.request_key});
 if(result.error)return unsaved(result.error);
 try{uuid(result.data)}catch{return lost}
 return {saved:input.execution_mode==='automatic'?'Zapisano delegację automatycznego zatwierdzania dla tej wersji polityki. Możliwość wykonania nadal zależy od warunków widocznych w monitorze.':'Zapisano tryb propozycji. Każde usunięcie wymaga osobnej zgody właściciela.'};
}
export async function revokeSchedule(companyId:string,state:SchedulerActionState,form:FormData):Promise<SchedulerActionState>{
 const {lost,refused,denied,unsaved}=failures(state,unknownRevoke,checkRevoke);
 let client;try{client=await owner(companyId)}catch(e){return denied(e,companyId)}
 if(form.get('confirmed')!=='on')return refused('Potwierdź wycofanie delegacji.');
 let expected,key;try{expected=revision(form.get('expected_revision'));key=requestKey(form);if(expected<1)throw Error()}catch{return refused('Odśwież monitor i spróbuj ponownie.')}
 const result=await client.rpc('revoke_retention_schedule',{target_company:companyId,expected_revision:expected,request_key:key});
 if(result.error)return unsaved(result.error);
 try{uuid(result.data)}catch{return lost}
 return {saved:'Wycofano delegację dla kolejnych działań harmonogramu. Rozpoczęte lub nieodwracalnie zatwierdzone usuwanie, również oczekujące na potwierdzenie rejestru, wymaga dokończenia; sprawdź listę żądań.'};
}
