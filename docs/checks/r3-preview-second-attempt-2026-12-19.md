# R3 — druga próba i notatka eksperta w przeglądarce na Preview (19.12.2026)

Zadanie SC-016l, krok R3 z `docs/ROADMAP.md`, issue #276. `docs/checks/r3-second-attempt-http-2026-12-19.md`
(SC-016k, PR #683) sprawdził zapis drugiej próby i notatki eksperta przez formularze strony bez
JavaScriptu i zostawił jako NOT RUN „kliknięcie w przeglądarce na Preview (z JavaScriptem)”. Ten
dokument to właśnie to przejście, tą samą metodą co `docs/checks/r3-preview-walk-2026-12-18.md` (SC-016d).

Tylko dane fikcyjne (firma z dopiskiem „(test)”, adresy `example.com`), tylko Preview. Nikomu nic nie
wysłano, produkcji nie dotykano, ustawień Vercel nie zmieniano, wartości sekretów nie czytano,
żadnej płatności nie było.

**Wynik: wszystkie sprawdzane kroki PASS. Błędów, które pozwalałyby zapisać coś bez uprawnień albo
zmienić pierwszą wersję, nie znaleziono. Jedna obserwacja na ekranie (O1) — formularz uzgodnienia
widoczny po zamknięciu sesji, zapis i tak jest odrzucony z polskim komunikatem.** Kodu aplikacji w tym
PR nie zmieniano.

## Na czym

- Preview gałęzi `integration`: wdrożenie `dpl_8sBKLNcdK2S2ypJzoBzrtLKbQ9Z9`, commit
  `cd0d551a9c4e88cd46ee9b066267aeeea280377c` (PR #683), stan READY. Dostęp do chronionego Preview przez
  tymczasowy link tylko do tego wdrożenia Preview (nie do produkcji, nie zapisany w repozytorium).
- Flaga `AC_PAIRED_SHEETS_PREVIEW=true` dla Preview `integration` (ustawiona wcześniej; tu niezmieniana).
- Baza `skillcheck-preview` (`orbyscrupgnupifzlqxp`). Produkcji nie dotykano.
- Przeglądarka: Chromium (Playwright) z włączonym JavaScriptem, okno 1280×900, skala 1, każde konto
  w osobnej sesji przeglądarki z prawdziwym logowaniem przez `/login`. Zrzuty zmniejszone do 32 kolorów.

## Dane testowe (tylko Preview)

Użyto firmy A z SC-016d („Spacer R3 AC Sp. z o.o. (test)”, opłacony testowo pakiet AC:
`available=1`, `used=0`). Jej sesja z 18.12.2026 jest zamknięta, a sesja jest jedna na rekrutację,
więc do tego przejścia dodano nową rekrutację w tej samej firmie.

| Co | Szczegóły |
|---|---|
| Konta | Z SC-016d: `r3-ac-walk-owner@example.com` (właściciel), `r3-ac-walk-asesor1@example.com`, `r3-ac-walk-asesor2@example.com` (rola `recruiter`, para asesorów). Nowe: `r3-ac-walk-asesor3@example.com` (rola `recruiter`, poza parą) i `r3-ac-walk-widz@example.com` (rola `viewer`). Hasła wylosowane, ustawione tylko w bazie Preview, nigdzie niezapisane. |
| Rekrutacja | „Rekrutacja testowa R3 druga próba” (to samo stanowisko co w SC-016d). |
| Finalistka | „Daria Drugapróba” (fikcyjne CV, zatwierdzone). Na krótką listę trafia się tylko z analizą CV zatwierdzoną przez człowieka, a na Preview nie ma klucza AI, więc analizę wpisano syntetycznie funkcjami pracownika analizy (`start_screening_analysis` → `claim_screening_attempt` → `complete_screening_analysis`, dostawca nie był wywoływany), potem `review_screening_result` i `add_recruitment_shortlist_entry` jako właściciel — tak samo jak w SC-016d. |

Dane wpisano przez SQL w projekcie Preview, jako dany użytkownik (rola `authenticated`), bez poczty
i bez klucza serwisowego. Wszystko dalej — sesja, arkusze, druga próba, notatki, zamknięcie — zrobiono
w przeglądarce, przez ekrany aplikacji.

## Wyniki

| # | Krok | Wynik | Co widać |
|---|---|---|---|
| 1 | Właściciel: sesja z szablonu HRBP, dodanie finalistki, otwarcie, para asesor1 + asesor2 do etapu 1 | PASS | „Sesja otwarta”, 4 etapy, „Obecnie: 1” (zrzut 01) |
| 2 | Asesor 1 i asesor 2 oddają niezależne arkusze etapu 1 | PASS | Po oddaniu obu: formularz „Uzgodnienie ocen” u asesorów pary |
| 3 | Asesor 1 zapisuje pierwszą próbę | PASS | Tekst pierwszej próby z autorem i czasem; formularz „Zapisz pierwszą próbę” znika dla etapu 1, pojawia się „Informacja zwrotna asesora” (zrzut 02) |
| 4 | Asesor 2 zapisuje informację zwrotną | PASS | Informacja zwrotna widoczna pod pierwszą próbą; pojawia się „Zapisz poprawioną pracę” (zrzut 03) |
| 5 | Asesor 3 (rekruter spoza pary) na tej samej stronie | PASS | Widzi zapisy, ale nie ma formularzy „Uzgodnienie ocen”, „Informacja zwrotna asesora” ani „Dowód zmiany” (zrzut 04) |
| 6 | Asesor 1 zapisuje poprawioną pracę | PASS | Pierwsza próba bez zmian (ten sam tekst i czas 13:26:11) obok poprawionej pracy (13:27:07); pojawia się „Dowód zmiany” (zrzut 05) |
| 7 | Asesor 3 wysyła w swojej przeglądarce skopiowany formularz „Dowód zmiany” asesora 1 | PASS | Odpowiedź strony 200, w bazie nic nie przybyło (nadal 3 wpisy) — baza odrzuciła zapis osoby spoza pary |
| 8 | Widz (`viewer`): strona sesji i ten sam skopiowany formularz | PASS | Strona sesji: 404 (zrzut 06); wysłany formularz: 404, w bazie nic nie przybyło |
| 9 | Asesor 1 zapisuje dowód zmiany („Zmiana potwierdzona dowodem” + fragment pracy) | PASS | Dowód zmiany z oceną, opisem i fragmentem; formularz znika (zrzut 07) |
| 10 | Notatka eksperta: asesor 2, potem asesor 1 dopisuje drugą | PASS | Obie notatki w sekcji „Konsultacja eksperta”, pierwsza nadal na miejscu; w bazie bez etapu (`stage` pusty) (zrzut 08) |
| 11 | Kontrola metody z kroków 7–8: asesor 1 wysyła skopiowany formularz notatki przy otwartej sesji | PASS | Trzecia notatka zapisana — skopiowany formularz działa, więc brak zapisu w krokach 7–8 to odmowa, a nie wada metody |
| 12 | Właściciel firmy: raport sesji | PASS | Cały łańcuch etapu 1 (pierwsza próba, informacja zwrotna, poprawiona praca, dowód zmiany) i trzy notatki eksperta z autorami (zrzuty 09) |
| 13 | Zamknięcie sesji przez właściciela | PASS | „Sesja zamknięta · otwarta 19.12.2026, 13:24:59 · zamknięta 19.12.2026, 13:29:27”; u właściciela żadnego formularza |
| 14 | Sesja zamknięta, asesor 1 | PASS | Zapisy widoczne, brak formularzy pierwszej próby, poprawionej pracy, dowodu zmiany i notatki (zrzuty 10). Wysłany skopiowany formularz notatki: odpowiedź 200, w bazie nic nie przybyło (nadal 3 notatki, ostatnia sprzed zamknięcia) |
| 15 | Sesja zamknięta: formularz „Uzgodnienie ocen”, który nadal widać (obserwacja O1) | PASS | Po kliknięciu „Zapisz uzgodnienie”: „Sesja nie jest otwarta. W szkicu i po zamknięciu nie można dodawać ocen, uzgodnień ani zapisów.” W bazie 0 uzgodnień (zrzut 11) |
| 16 | Pierwsza wersja bez zmian do końca | PASS | W bazie wpis „pierwsza próba” ma ten sam czas i tę samą sumę kontrolną treści przed i po wszystkich krokach; łącznie 7 wpisów: pierwsza próba, informacja zwrotna, poprawiona praca, dowód zmiany, 3 notatki |
| 17 | Pakiet nie jest zużywany przez sesję | PASS | Po zamknięciu w bazie `available=1`, `used=0` |

Zrzuty: `docs/checks/sc016l-r3-preview-second-attempt-2026-12-19/` — `01-wlasciciel-sesja-otwarta.png`,
`02-asesor1-pierwsza-proba.png`, `03-asesor2-informacja-zwrotna.png`, `04-asesor3-spoza-pary.png`,
`05-asesor1-poprawiona-praca.png`, `06-widz-404.png`, `07-asesor1-dowod-zmiany.png`,
`08-asesor1-notatki-eksperta.png`, `09-wlasciciel-etap1.png`, `09-wlasciciel-naglowek.png`,
`09-wlasciciel-notatki.png`, `10-zamknieta-asesor1-etap1.png`, `10-zamknieta-asesor1-naglowek.png`,
`10-zamknieta-asesor1-notatki.png`, `11-zamknieta-uzgodnienie-odmowa.png`. Zrzuty 09 zrobiono po
zamknięciu sesji (raport właściciela jest wtedy taki sam, tylko bez formularzy).

## Błędy i obserwacje

Nie znaleziono błędu, który pozwalałby zapisać coś bez uprawnień, po zamknięciu sesji albo zmienić
pierwszą wersję. Kodu w tym PR nie zmieniano.

Obserwacje (do ewentualnego osobnego kroku, bez decyzji tutaj):

- O1. Po zamknięciu sesji asesor pary, która nie ma jeszcze uzgodnienia, nadal widzi formularz
  „Uzgodnienie ocen” (a drugi asesor — „Odpowiedź na zapis uzgodnienia”, jeśli zapis czeka na
  odpowiedź). Na stronie `assessment-center/page.tsx` te dwa formularze zależą od `editable`, a nie od
  `processOpen` (sesja otwarta), jak pozostałe formularze. Zapis jest odrzucany przez bazę z polskim
  komunikatem (krok 15), więc to niespójność ekranu, nie luka. W SC-016d tego nie widać, bo tam
  wszystkie uzgodnienia były zrobione przed zamknięciem.
- O2. Formularze „Zapisz pierwszą próbę” i „Zapisz poprawioną pracę” widzi każdy członek zespołu
  z prawem edycji (także asesor 3 spoza pary) i dla każdego etapu, także bez przypisanej pary. Tak
  jest napisany ekran (praca finalisty, nie ocena); informację zwrotną i dowód zmiany może zapisać tylko
  asesor pary. Bez zmian, tylko do wiadomości.
- O3. Widz dostaje ogólną stronę 404 po angielsku („This page could not be found.”). Odmowa poprawna;
  tekst strony 404 nie jest częścią tego kroku.

## Granice (NOT RUN i czego to przejście nie dowodzi)

- Dowód zmiany z oceną „Niewystarczające dane” (pusty fragment) — NOT RUN w przeglądarce; sprawdzony
  w teście HTTP SC-016k (PR #683).
- Odmowa dla roli spoza pary sprawdzona przez wysłanie skopiowanego formularza (krok 7), bo ekran
  takiej osobie formularza nie pokazuje. Polski komunikat błędu przy tej odmowie nie jest widoczny
  (formularz wysłany bez obsługi JavaScriptu nie zwraca stanu); dowodem jest brak zapisu w bazie.
- Druga próba sprawdzona dla jednego etapu i jednej finalistki; reguły dla wielu etapów i osób
  sprawdzają testy bazy (`tests/ac-session-database.test.mjs`, `tests/sc016a-ac-end-to-end-database.test.mjs`).
- Zakup pakietu przez prawdziwy formularz Stripe w trybie testowym — NOT RUN (brak testowych kluczy
  Stripe na Preview); użyto pakietu z SC-016d. Analiza CV przez dostawcę AI — NOT RUN (syntetyczny wynik).

## Dane testowe dodane na Preview

Dwa konta `example.com` (asesor 3, widz) dodane do firmy A; nowe hasła trzech kont z SC-016d; jedna
rekrutacja „(test)”, jedna fikcyjna kandydatka z CV, jedna syntetyczna analiza CV z zatwierdzeniem,
jeden wpis krótkiej listy, sesja AC (zamknięta) z 4 etapami, 1 parą arkuszy (oba oddane),
7 wpisami drugiej próby i notatek. Wszystko fikcyjne, tylko Preview.
