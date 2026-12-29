import type { EditorState as FormState } from './position-fields';

// Zapis, po którym nie wiadomo, czy baza go przyjęła (zerwane połączenie, 5xx), może być już w bazie. Dlatego
// „nie zapisano” wolno mówić tylko przy kodzie odmowy: klasy 22, 23, 42, 55, P0 i 57014 albo brak tabeli w schemacie API.
export function writeRejected(error: { code?: string | null } | null | undefined): boolean {
  const code = error?.code ?? '';
  return /^(22|23|42|55|P0)\w{3}$/.test(code) || code === '57014' || code === 'PGRST205' || code === 'PGRST204';
}

// unknown (SC-005an, #986): wynik wcześniejszej próby zapisu z tego formularza nie jest znany; znika dopiero po udanym
// zapisie. Typ jest tutaj, bo lib/position-fields.ts należy też do screening-workera (#461).
// notice i confirm (SC-005bd, #1109): informacja bez zapisu oraz ostrzeżenie, które trzeba potwierdzić przed zapisem.
export type EditorState = FormState & { unknown?: true; notice?: string; confirm?: string };
// An optional version belongs to the confirmed save, never to any later page refresh.
export type VersionedEditorState<T> = EditorState & { savedVersion?: T };

// SC-005an (#986): po nieznanym wyniku każdy kolejny komunikat formularza mówi też, że wcześniejsza próba mogła się
// udać i gdzie to sprawdzić (tekst unknown). Pierwsza próba dostaje sam komunikat.
export const retryRefused = 'Ta ponowna próba została odrzucona i nic nie zapisała.';
export function afterUnknown(state: EditorState, message: string, unknown: string): EditorState {
  return state.unknown ? { error: `${message} Wcześniejsza próba mogła się jednak udać. ${unknown}`, unknown: true } : { error: message };
}
// Odmowa z braku uprawnień zostaje samą odmową, ale formularz dalej pamięta nieznany wynik.
export function readOnly(state: EditorState): EditorState {
  return { error: 'Masz dostęp tylko do odczytu.', ...(state.unknown && { unknown: true }) };
}

// SC-005ar (#1038): poprawki i zatwierdzenie tekstu CV. Tutaj, bo te same teksty pokazują akcje i formularz.
export const unknownCvEdit = 'Nie wiemy, czy poprawki zostały zapisane. Dane pozostały w formularzu. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie CV tego kandydata, czy ten dokument ma wyższy numer wersji i Twoje poprawki w tekście.';
export const unknownCvReview = 'Nie wiemy, czy tekst został zatwierdzony. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie CV tego kandydata, czy ten dokument ma oznaczenie „Sprawdzone przez rekrutera”.';

// SC-005ay (#1081): poprawka danych kandydata. Tutaj, bo ten sam tekst pokazują akcja i formularz.
export const unknownCandidateEdit = 'Nie wiemy, czy zmiany danych kandydata zostały zapisane. Dane pozostały w formularzu. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie tego kandydata, czy dane są już zmienione.';

// SC-005be (#1107): edycja stanowiska. Tutaj, bo ten sam tekst pokazują akcja i formularz.
export const unknownPositionEdit = 'Nie wiemy, czy zmiany stanowiska zostały zapisane. Dane pozostały w formularzu. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie tego stanowiska, czy zmiany są zapisane.';
// SC-005az (#1088): nazwa i status rekrutacji. Tutaj, bo te same teksty pokazują akcje i formularze.
export const unknownRecruitmentName = 'Nie wiemy, czy nowa nazwa rekrutacji została zapisana. Nazwa pozostała w formularzu. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie tej rekrutacji, jaką ma nazwę.';
export const unknownRecruitmentStatus = 'Nie wiemy, czy status rekrutacji został zmieniony. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie tej rekrutacji, jaki jest „Status rekrutacji”.';

// SC-015aa (#1130): przesunięcie kandydata i decyzja człowieka. Tutaj, bo te same teksty pokazują akcje i formularze.
export const checkMove = 'Odśwież stronę i sprawdź „Aktualny etap”, zanim spróbujesz ponownie.';
export const unknownMove = `Nie wiemy, czy kandydat został przesunięty. ${checkMove}`;
// Baza dopisuje każdą decyzję do historii, także taką samą, więc ponowienie może dać drugi wpis.
export const checkDecision = 'Skopiuj uzasadnienie, bo odświeżenie strony je usunie. '
  + 'Potem odśwież stronę i sprawdź „Historia decyzji”, zanim spróbujesz ponownie.';
export const unknownDecision = `Nie wiemy, czy decyzja została zapisana. ${checkDecision}`;
