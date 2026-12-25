# SC-005a: CV → wynik na ekranie → przegląd, według ról (21.12.2026)

Zadanie: issue #613, część 1 (R0 SC-005 + SC-006). Tylko test. Bez migracji, bez zmian w kodzie
aplikacji, bez produkcji, bez klucza AI i bez wysyłek. Dane wyłącznie fikcyjne; odpowiedź OpenAI
udaje atrapa. **Przejście na Preview z prawdziwym AI: NOT RUN.**

Plik testu: `tests/sc005-cv-result-roles-database.test.mjs`. Uruchamia go istniejąca grupa
`npm run test:candidate-report-db` (CI). PostgreSQL 16, pełny łańcuch migracji.

## Co sprawdza

- Wgranie CV (plik TXT), poprawka i zatwierdzenie anonimizacji, start i ponowienie analizy,
  weryfikacja wierszy, zatwierdzenie analizy: prawdziwe akcje aplikacji.
- Analiza: prawdziwy kod pracownika (żądanie, walidacja, zapis). Do modelu idzie tylko
  zanonimizowany tekst CV i kryteria; imienia, nazwiska, e-maila i telefonu w żądaniu nie ma.
- Każdy wiersz z werdyktem innym niż „brak informacji" ma dokładny cytat z CV.
- Strona analizy i raport dają właścicielowi, rekruterowi i „tylko odczyt" tę samą treść.
  „Tylko odczyt" nie ma formularzy, a akcje i baza mu odmawiają.
- Inna firma, osoba spoza firm i niezalogowany nie widzą nic.
- Dowód negatywny (w wycofanych transakcjach): po błędnym nadaniu dostępu kontrole się wywalają.

## Macierz ról (z faktycznych prób w teście)

| Działanie | Zarządzający | Rekruter | Tylko odczyt | Inna firma / spoza firm / niezalogowany |
|---|---|---|---|---|
| Strona CV (także oryginał z danymi osobowymi) | tak | tak | tak | nie |
| Dodanie CV, poprawka anonimizacji, zatwierdzenie CV | tak | tak | nie | nie |
| Start i ponowienie analizy | tak | tak | nie | nie |
| Strona z wynikiem | tak | tak | tak | nie |
| Weryfikacja wiersza, zatwierdzenie analizy | tak | tak | nie | nie |
| Dodanie i usunięcie z krótkiej listy (tylko funkcje bazy) | tak | tak | nie | nie |
| Ranking, krótka lista, raport i CSV | tak | tak | tak | nie |

## Ustalenia (w SC-005a nic nie zmieniałem; punkt 1 rozwiązany w #701, punkt 3 poprawiony w SC-005b i SC-005c)

1. **Krótkiej listy nie dało się ułożyć w aplikacji. ROZWIĄZANE w PR #701 (SC-008a):** kandydata
   dodaje się i usuwa na ekranie analizy. Stan z dnia testu: `add_recruitment_shortlist_entry` i
   `remove_recruitment_shortlist_entry` istniały w bazie, ale nie wołała ich żadna akcja ani strona.
2. Nowe analizy (macierz dowodów) nie dają punktów ani miejsca w rankingu i nie ma „sugestii"
   do listy; zostaje wybór ręczny. Tak opisuje to komentarz w migracji pracownika.
3. Cytat spoza CV w obecnym formacie nie odrzuca całej odpowiedzi: cytat jest wyrzucany, wiersz
   bez prawdziwego cytatu dostaje „brak informacji", wynik się zapisuje. Całość odrzuca baza
   i starszy format v1. W SC-005a wyjaśnienie tekstowe AI z takiego wiersza zostawało; od SC-005b
   (issue #702) nie jest zapisywane ani pokazywane, jeśli model twierdził coś innego niż „brak
   informacji". Od SC-005c (issue #705) w takim wierszu nie ma też tekstu AI w polu „brakujące
   informacje", a zamiast pytania AI jest stałe neutralne pytanie o wymaganie (`lib/gap-question.ts`),
   także w pytaniach indywidualnych. Wiersze z prawdziwym cytatem i wiersze, które model sam uznał za
   „brak informacji", są bez zmian. Starych zapisanych wyników to nie zmienia, a na produkcji działa
   dopiero po wdrożeniu pracownika analizy.
4. Tekstowe uzasadnienie AI może być puste; obowiązkowy jest cytat.

## Czego to nie obejmuje

PDF i DOCX, wgrywanie wielu CV, przeglądarka, funkcja brzegowa pod Deno (jej wywołania SQL test
powtarza), bramka AI (domyślnie wyłączona), Preview z prawdziwym AI.

## Wyniki (lokalnie, PostgreSQL 16.15)

- sam plik: 9 testów (1 główny + 8 podtestów), 9 zaliczonych.
- `npm run test:candidate-report-db`: 53 zaliczone, 0 błędów, 0 pominiętych.
- `npm run typecheck`: bez błędów. `npm run build`: pierwsze uruchomienie przerwane kodem 1 (Next.js zatrzymał je,
  żeby pokazać zalecenie aktualizacji), drugie bez zmian: kod 0.
- CI: wynik w opisie PR.
