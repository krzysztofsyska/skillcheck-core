# SC-014a: test kompetencji od początku do końca, oba tryby (18.12.2026)

Zadanie: issue #653 (R1). Tylko test. Bez migracji, bez zmian w kodzie aplikacji, bez produkcji,
bez klucza AI i bez wysyłek. Dane wyłącznie fikcyjne; „AI" to atrapa (dostawca `synthetic`).

Plik testu: `tests/sc014a-competency-end-to-end-database.test.mjs`. Uruchamia go istniejąca grupa
`npm run test:exercise-ai-auto-access-db` (ta sama, którą CI już uruchamia). Test działa na zwykłym
PostgreSQL 16 z pełnym łańcuchem migracji.

## Co sprawdza

Tryb ręczny (firma z pakietem WERYFIKACJA):
1. Propozycja zadania od AI czeka; przed zatwierdzeniem nikt nie dostaje dostępu.
2. Rekruter zatwierdza. Dostęp dostaje tylko kandydat z krótkiej listy. Kandydat spoza listy
   dostaje odmowę i nic po nim nie zostaje (reguła R1). Czytelnik firmy też dostaje odmowę.
3. Kandydat z listy wchodzi jednorazowym linkiem, zaczyna i wysyła odpowiedź.
4. Rekruter zapisuje ocenę człowieka z dokładnym cytatem z odpowiedzi. Sekcja „Test kompetencji"
   raportu kandydata (ten sam kod, którego używa strona raportu) pokazuje ocenę, cytat i opis
   poziomu; kryterium bez danych zostaje jawnym brakiem; w danych nie ma punktów, rankingu ani decyzji.
5. Czytelnik firmy i obca firma nie dostają ani sekcji, ani odpowiedzi.

Tryb automatyczny (`auto_release`, druga firma z pakietem WERYFIKACJA):
1. Zadanie jest zwolnione bez żadnego kliknięcia rekrutera (`approval_mode = auto`).
2. Dostęp powstaje tylko dla kandydata z krótkiej listy; kandydat spoza listy nie ma nic.
   Sekret linku nie jest zwracany; rekruter przekazuje link istniejącą rotacją.
3. Ta sama ścieżka: odpowiedź kandydata, ocena z cytatem, sekcja w raporcie.
4. Kandydat dopisany później do listy dostaje dostęp raz; usunięty z listy nic nowego nie dostaje.

Odmowy i dowód negatywny:
- Firma bez pakietu WERYFIKACJA lub ASSESSMENT CENTER: wydanie ręczne i automatyczne odrzucone
  (`PT402`), żadnego dostępu ani podejścia w bazie.
- Dowód negatywny: wpisujemy „zabłąkany" dostęp dla kandydata spoza listy (w transakcji, potem
  wycofanej). Ta sama kontrola „tylko krótka lista" od razu się wywala, a baza i tak nie pozwala
  przekazać takiego linku (rotacja daje odmowę). Po wycofaniu kontrola znów jest zielona.
  Wniosek: kontrola faktycznie wykryłaby wyciek.

## Wyniki (uruchomione lokalnie, PostgreSQL 16.15, pełny łańcuch migracji)

- `node --experimental-strip-types --test tests/sc014a-competency-end-to-end-database.test.mjs`:
  10 testów (1 główny + 9 podtestów), 10 zaliczonych, 0 błędów, 0 pominiętych.
- `npm run test:exercise-ai-auto-access-db` (cała grupa razem z nowym plikiem): 23 zaliczone, 0 błędów,
  0 pominiętych.
- `npm run typecheck`: bez błędów.
- `npm run build`: NOT RUN (zmiana tylko w teście i dokumentach).
- CI: wynik w opisie PR.

## Czego to nie obejmuje

- Krok 3a na Preview z prawdziwym AI: nadal czeka na klucz dostawcy AI (decyzja właściciela).
- Strona kandydata w przeglądarce: pokrywa ją `tests/competency-candidate-journey.test.mjs`
  i przejście na Preview z 26.11.2026.
- Prawdziwa wysyłka linku e-mailem: zamknięta do decyzji właściciela (SC-010 cz. B).

## Znalezione błędy

Brak. Nie zmieniałem bazy ani kodu aplikacji.

## Uwaga techniczna

W `package.json` grupa `test:exercise-ai-auto-access-db` dostała flagę `--experimental-strip-types`
(jak inne grupy z importem plików `.ts`), bo nowy test importuje kod raportu z `lib/`.
