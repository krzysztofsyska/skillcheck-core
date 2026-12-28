export const messages: Record<string, string> = {
  draft_saved: "Szkic zapisany. Sprawdź podgląd poniżej i opublikuj, gdy wszystko się zgadza.",
  asset_saved: "Plik zapisany. Wybierz go w szkicu i zapisz szkic.",
  published: "Marka opublikowana. Panel firmy wyświetla teraz tę wersję.",
  rolled_back: "Przywrócono wcześniejszą wersję jako nową wersję opublikowaną.",
  invalid: "Nie zapisano szkicu.",
  contrast_insufficient: "Za słaby kontrast kolorów — popraw kolory.",
  color_invalid: "Nieprawidłowy kolor — użyj zapisu #RRGGBB.",
  config_invalid: "Nieprawidłowa konfiguracja.",
  asset_invalid: "Nie przyjęto pliku.",
  // SC-020f: zapis pliku nie udał się z przyczyny po stronie usługi; nic nie zapisano.
  asset_retry: "Plik nie został zapisany z powodu chwilowego błędu. Spróbuj ponownie.",
  asset_limit: "Osiągnięto limit plików marki dla firmy (50 plików). Pliki marki są przechowywane na stałe jako historia; aby zwiększyć limit, skontaktuj się z obsługą.",
  draft_changed: "Szkic zmienił się po wyświetleniu podglądu. Sprawdź podgląd jeszcze raz i opublikuj ponownie.",
  version_unavailable: "Tej wersji nie można przywrócić.",
  forbidden: "Markę może zmieniać tylko właściciel konta firmy.",
  storage_unavailable: "Przechowywanie plików jest niedostępne w tym środowisku.",
  failed: "Nie udało się zapisać zmian. Spróbuj ponownie.",
  // SC-020g (#1045): nie wiadomo, czy baza przyjęła zmianę; nazwy w cudzysłowach są na stronie marki.
  draft_unknown: "Nie wiemy, czy szkic został zapisany. Wpisane dane pozostały w formularzu. Zanim spróbujesz ponownie, otwórz tę stronę w nowej karcie i sprawdź w części „Podgląd szkicu” godzinę przy „Szkic zapisany” i treść podglądu.",
  asset_unknown: "Nie wiemy, czy plik został zapisany. Zanim wgrasz go ponownie, sprawdź, czy jest już na liście „Logo” albo „Favicon” w części „Szkic”. Drugie wgranie doda ten sam plik jeszcze raz i zajmie miejsce w limicie.",
  publish_unknown: "Nie wiemy, czy marka została opublikowana. Zanim spróbujesz ponownie, sprawdź numer i godzinę przy „Opublikowana wersja” oraz „Historia wersji”. Jeśli kolejna próba powie, że szkic się zmienił, publikacja mogła już się udać.",
  rollback_unknown: "Nie wiemy, czy wersja została przywrócona. Zanim spróbujesz ponownie, sprawdź numer i godzinę przy „Opublikowana wersja” oraz „Historia wersji”. Ponowienie udanej próby opublikuje jeszcze jedną wersję.",
  // SC-020d: dostęp nie dał się sprawdzić, więc akcja nic nie zrobiła.
  access_retry: "Z powodu chwilowego błędu nic nie zmieniono — spróbuj ponownie.",
};
