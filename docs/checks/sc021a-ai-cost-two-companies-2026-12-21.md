# SC-021a: koszty AI dwóch fikcyjnych firm, część bez klucza AI (21.12.2026)

Zadanie: issue #81 (R9, krok 1). Tylko test. Bez migracji, bez zmian w kodzie aplikacji, bez produkcji,
bez klucza AI i bez sieci. Dane wyłącznie fikcyjne; dostawca AI to atrapa.

Plik testu: `tests/sc021a-ai-cost-two-companies-database.test.mjs`. Uruchamia go istniejąca grupa
`npm run test:ai-budget-db` (ta sama, którą CI już uruchamia). Test działa na zwykłym PostgreSQL 16
z pełnym łańcuchem migracji i używa prawdziwego kodu: worker analizy CV, generowanie zadań, gateway,
rejestr kosztów, budżety, panel operatora.

## Co sprawdza

1. Koszt każdego zlecenia: każda próba (także ponowienie i zlecenie nieudane, ale naliczone) ma wiersz
   we właściwej firmie, z modelem, tokenami i kosztem. Powtórzony zapis i powtórzone zlecenie niczego
   nie księgują drugi raz.
2. Zgodność z rachunkiem **syntetycznym**: test sam liczy rachunek z tokenów atrapy i cennika wpisanego
   w teście. Różnica jest mniejsza niż 5% (faktycznie poniżej 1 mikro-USD na próbę, z zaokrąglenia w górę).
   Ta sama kwota jest w panelu operatora. **To nie jest porównanie z rachunkiem prawdziwego dostawcy.**
3. Firma A: ostrzeżenie przy 80%, blokada nowych zleceń przy 100% z czytelnym komunikatem, bez wywołania
   dostawcy; odrzucona analiza CV wraca do pakietu. Zlecenie w toku ponawia próbę i kończy się wynikiem,
   mimo że limit został już przekroczony.
4. Rozdzielenie: gdy A jest zablokowana, B pracuje normalnie. Żadna firma nie czyta kosztów, budżetu ani
   zdarzeń drugiej; kosztu A nie da się zapisać na B.
5. Wybór modelu: nowa wersja polityki zmienia model w żądaniu i w rejestrze, powrót przywraca poprzedni.
   Dostawca nieaktywny nie jest użyty, nawet gdy polityka wskazuje go jako najtańszego.

Dowody negatywne (zawsze w wycofanej transakcji): po kolei psujemy regułę odczytu kosztów, regułę zdarzeń,
funkcję dostępu do firmy i uprawnienia do tabel budżetu. Kontrola za każdym razem wskazuje dokładnie to,
co wycieka, a po wycofaniu znów jest czysta. Podwójnie zaksięgowana próba psuje zgodność z rachunkiem.

## Wyniki (uruchomione lokalnie, PostgreSQL 16.15, pełny łańcuch migracji)

- `node --test tests/sc021a-ai-cost-two-companies-database.test.mjs`: 9 testów (1 główny + 8 podtestów),
  9 zaliczonych, 0 błędów, 0 pominiętych.
- `npm run test:ai-budget-db` (cała grupa z nowym plikiem): 17 zaliczonych, 0 błędów, 0 pominiętych.
- `npm run typecheck`: bez błędów.
- `npm run build`: aplikacja kompiluje się; pierwsze uruchomienie zakończyło się kodem 1 po poprawnej
  kompilacji (Next.js zatrzymał je, żeby pokazać zalecenie aktualizacji), drugie bez zmian: kod 0.
- CI: wynik w opisie PR.

## Czego to nie obejmuje

- Przejście na Preview: **NOT RUN** (brak klucza dostawcy AI na Preview, decyzja właściciela).
- Porównanie z rachunkiem prawdziwego dostawcy AI: **NOT RUN** (z tego samego powodu). Próg 5% z ROADMAP
  jest więc nadal niepotwierdzony na prawdziwych danych.
- Stawki w bazie są testowe (`placeholder`), to nie są ceny dostawcy.
- Plik workera Edge (Deno) nie jest uruchamiany; test wywołuje te same funkcje bazy w tej samej kolejności.

## Co warto wiedzieć

- Sama zmiana polityki nie przełączy dziś modelu w analizie CV ani w generowaniu zadań: model jest wpisany
  w kontrakt wyniku (a dla zadań także na listę dozwolonych w bazie). Oba moduły odrzucają taką politykę
  przed wywołaniem dostawcy, bez kosztu. Zmianę modelu i powrót test pokazuje więc na samym gatewayu,
  z prawdziwym rejestrem i budżetem.
- Gdy dostawca naliczy koszt, a odpowiedź do nas nie dotrze, rejestr pokazuje próbę bez kosztu. Suma
  w rejestrze jest wtedy niższa niż rachunek dostawcy; budżet liczy taką próbę z zapasem. Przy porównaniu
  z prawdziwym rachunkiem trzeba osobno sprawdzić próby ze statusem `unknown`.
- Rezerwacja budżetu używa stawki modelu z tabeli szacunków, a nie modelu z polityki. Przed przejściem na
  droższy model trzeba dodać nowy szacunek, inaczej rezerwacja będzie za niska.

## Znalezione błędy

Brak. Nie zmieniałem bazy ani kodu aplikacji.
