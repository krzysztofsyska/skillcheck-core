'use client';
import { useActionState, useState } from 'react';
import Link from 'next/link';
import { generateExerciseProposal } from './exercise-generation-action';
type Props = {
  companyId:string;recruitmentId:string;requestKey:string;positionStamp:string;companyStamp:string|null;
  /** Tryb „Automatycznie” (R1). Odczytany po stronie serwera, false = tryb ręczny, null = tryb nieznany (SC-014m). */
  autoRelease?:boolean|null;
  /** Profil firmy nie dał się odczytać (błąd albo wyjątek). Formularza nie ma, wynik zostaje (SC-014o). */
  profileUnreadable?:boolean;
};
export function ExerciseGenerationForm(props:Props) {
  const [requestKey,setRequestKey]=useState(props.requestKey);
  // Only the explicit new-attempt button rotates the key. A new keyed child
  // clears both the previous result and the consent checkbox, without submitting.
  return <GenerationAttempt {...props} key={requestKey} requestKey={requestKey}
    onNewAttempt={()=>setRequestKey(crypto.randomUUID())}/>;
}
function GenerationAttempt({companyId,recruitmentId,requestKey,positionStamp,companyStamp,autoRelease=false,profileUnreadable=false,onNewAttempt}:Props&{onNewAttempt:()=>void}) {
  const [state,action,pending]=useActionState(generateExerciseProposal.bind(null,companyId,recruitmentId,requestKey,positionStamp,companyStamp),{});
  const exercisesHref=`/dashboard/${companyId}/recruitments/${recruitmentId}/exercises`;
  // SC-014o (#819): profilu firmy nie udało się odczytać = formularza nie ma; jeden komunikat, także gdy tryb też nie działa.
  if(profileUnreadable) return state.exerciseId
    ? <p role="status">Propozycja jest gotowa. <Link href={`${exercisesHref}/${state.exerciseId}`}>Zobacz zadanie</Link></p>
    : <p role="alert">Nie udało się odczytać danych potrzebnych do przygotowania zadania AI. <a href={exercisesHref}>Spróbuj ponownie</a></p>;
  // SC-014m (#811): tryb nieznany = formularza nie ma. Nie obiecujemy zatwierdzenia ani automatycznego zatwierdzenia.
  // Wynik poprzedniej, udanej próby zostaje (strona jest odświeżana po generowaniu), bez zmiany treści linku.
  if(autoRelease===null) return state.exerciseId
    ? <p role="status">Propozycja jest gotowa. <Link href={`${exercisesHref}/${state.exerciseId}`}>Zobacz zadanie</Link></p>
    : <p role="alert">Nie udało się odczytać trybu zatwierdzania, dlatego propozycji AI nie można teraz przygotować. <a href={exercisesHref}>Spróbuj ponownie</a></p>;
  return <form action={action}>
    <p>AI przygotuje zadanie na podstawie profilu firmy i stanowiska. Dane kandydatów nie są przekazywane.
      {autoRelease
        ? ' W trybie „Automatycznie” zadanie jest zatwierdzane od razu i dostęp dostaje tylko kandydat z shortlisty. Możesz je przeczytać i poprawić.'
        : ' Propozycję trzeba przeczytać i zatwierdzić przed użyciem.'} Limit wynosi do 20 prób na rekrutację; nieudane próby też go zużywają.</p>
    <fieldset disabled={pending||Boolean(state.exerciseId)||state.terminalFailure}>
      <label><input type="checkbox" name="confirm" value="yes" required/> Potwierdzam przekazanie profilu firmy i stanowiska do AI.</label>
      <button type="submit">{pending?'Przygotowywanie propozycji…':'Przygotuj propozycję AI'}</button>
    </fieldset>
    {state.error&&<p role="alert">{state.error}</p>}
    {state.terminalFailure&&!state.exerciseId&&<button type="button" disabled={pending} onClick={onNewAttempt}>Rozpocznij nową próbę AI (zużyje kolejną próbę z limitu)</button>}
    {state.exerciseId&&<p role="status">Propozycja jest gotowa. <Link href={`${exercisesHref}/${state.exerciseId}`}>{autoRelease===false?'Przeczytaj i zatwierdź':'Zobacz zadanie'}</Link></p>}
  </form>;
}
