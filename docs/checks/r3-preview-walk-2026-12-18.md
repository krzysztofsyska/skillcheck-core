# R3 — cała sesja Assessment Center na Preview (18.12.2026)

Zadanie SC-016d (issue #654), krok R3 z `docs/ROADMAP.md`: przejście sesji Assessment Center na
Preview dla firmy z pakietem AC, z dwoma kontami asesorów, oraz odmowa dla firmy bez pakietu.
Kontekst: `docs/checks/audit-weryfikacja-ac-2026-12-18.md` (sekcja 3, zadanie nr 2) i
`docs/checks/sc016a-ac-end-to-end-2026-11-27.md`.

Tylko dane fikcyjne (firmy z dopiskiem „(test)”, adresy `example.com`), tylko Preview. Nikomu nic nie
wysłano, produkcji nie dotykano, ustawień Vercel nie zmieniano, wartości sekretów nie czytano,
żadnej prawdziwej płatności nie było.

**Wynik: wszystkie sprawdzane kroki PASS. Nie znaleziono błędów w kodzie aplikacji.**

## Na czym

- Preview gałęzi `integration`: wdrożenie `dpl_HxdrhkS3HWRoVHCi9MNakT8NqW78`, commit
  `1fb5a8bfeb2eb1c8557a015da0121314f38c5019` (PR #652), stan READY. Dostęp do chronionego Preview
  przez tymczasowy link tylko do tego wdrożenia Preview (nie do produkcji, nie zapisany w repozytorium).
- Flaga `AC_PAIRED_SHEETS_PREVIEW=true` dla Preview `integration` (ustawiona wcześniej; tu niezmieniana).
- Baza `skillcheck-preview` (`orbyscrupgnupifzlqxp`). Produkcji nie dotykano.
- Przeglądarka: Chromium (Playwright), okno 1280×900, skala 2; zrzuty zmniejszone do 32 kolorów.

## Dane testowe (tylko Preview)

Założone przez SQL w projekcie Preview (bez poczty i bez klucza serwisowego), w miarę możliwości tymi
samymi funkcjami bazy, których używa aplikacja, wywołanymi jako dany użytkownik:

| Co | Szczegóły |
|---|---|
| Konta | `r3-ac-walk-owner@example.com` (właściciel firmy A), `r3-ac-walk-asesor1@example.com` i `r3-ac-walk-asesor2@example.com` (rola `recruiter` w firmie A — dwaj asesorzy), `r3-ac-walk-bez-pakietu@example.com` (właściciel firmy B). Hasła wylosowane, ustawione tylko w bazie Preview, nigdzie niezapisane. |
| Firma A z pakietem | „Spacer R3 AC Sp. z o.o. (test)” (`create_company`), stanowisko „HR Business Partner (test R3)”, rekrutacja „Rekrutacja testowa R3 AC”. |
| Pakiet AC dla firmy A | Tak, jak robi to zapłacone zamówienie w trybie testowym Stripe: wiersz `sc19_stripe.package_orders` (`mode='test'`, `ASSESSMENT_CENTER`, 1 499,00 zł, konto `ktig-consulting`), potem jedyna ścieżka nadania `sc19_stripe.grant_package` i oznaczenie zamówienia jako `paid` — dokładnie jak w `tests/sc016a-ac-end-to-end-database.test.mjs`. Wynik: `sc19_commerce.entitlements(package:ASSESSMENT_CENTER)` `available=1`, `used=0`, plus pula 50 CV. Bez połączenia ze Stripe. |
| Finaliści firmy A | „Anna Finalistka” i „Bartosz Finalista” (fikcyjne CV). Na krótką listę trafia się tylko z analizą CV zatwierdzoną przez człowieka, a na Preview nie ma klucza AI, więc analizę wpisano syntetycznie funkcjami pracownika analizy (`start_screening_analysis` → `claim_screening_attempt` → `complete_screening_analysis`, dostawca nie był wywoływany), potem `review_screening_result` (zatwierdzenie) i `add_recruitment_shortlist_entry` jako właściciel. |
| Firma B bez pakietu | „Spacer R3 Bez Pakietu AC Sp. z o.o. (test)”, rekrutacja „Rekrutacja testowa R3 bez pakietu”, kandydat „Cezary Bezpakietowy”, ćwiczenie Assessment Center „Symulacja rozmowy (test R3)” (`save_exercise_definition`), asesor1 dodany jako `recruiter` (żeby ekran pary miał dwie osoby do wyboru). Bez pakietu AC. |

Całą sesję (szablon, finaliści, otwarcie, przypisanie asesorów, arkusze, uzgodnienia, odpowiedzi,
raport, CSV, zamknięcie) wykonano już w przeglądarce, przez ekrany aplikacji.

## Wyniki

| # | Krok | Wynik | Co widać |
|---|---|---|---|
| 1 | Firma B (bez pakietu): ekran sesji AC | PASS | Zamiast formularza: „Sesja Assessment Center jest dostępna dla firm z opłaconym pakietem ASSESSMENT CENTER. Twoja firma nie ma jeszcze tego pakietu.” (zrzut 01) |
| 2 | Firma B: przypisanie pary asesorów do ćwiczenia AC (komunikat z PR #641) | PASS | Po „Przypisz asesorów”: „Przypisanie asesorów jest dostępne dla firm z opłaconym pakietem ASSESSMENT CENTER. Twoja firma nie ma jeszcze tego pakietu.” W bazie: 0 par, 0 sesji firmy B (zrzut 02) |
| 3 | Firma A: „Utwórz sesję z szablonu HRBP” | PASS | Sesja w szkicu, 4 etapy z szablonu (zrzut 03 — ekran przed utworzeniem) |
| 4 | Dodanie 2 finalistów z krótkiej listy | PASS | „Obecnie: 2”; „Na krótkiej liście nie ma kolejnych osób do dodania.” |
| 5 | Otwarcie sesji (wymaga pakietu) | PASS | „Sesja otwarta · otwarta 18.12.2026, 08:32:35” |
| 6 | Przypisanie pary asesorów (asesor1 + asesor2) do 4 etapów × 2 finalistów | PASS | 8 par; raport „Czeka na oddanie obu niezależnych arkuszy.” (zrzut 04) |
| 7 | Asesor 1 oddaje 8 niezależnych arkuszy | PASS | Link „Oddaj swój niezależny arkusz” → arkusz z opisem poziomów; po oddaniu: „Porównanie będzie dostępne po oddaniu obu arkuszy.” — drugiego arkusza nie widać (zrzuty 05, 07) |
| 8 | Asesor 2 oddaje 8 arkuszy (raz inna ocena: „Powyżej wymagań”) | PASS | Po oddaniu obu: „Porównanie dwóch arkuszy”, „Różne oceny asesorów” przy rozbieżności (zrzuty 06, 08) |
| 9 | Uzgodnienie (asesor 1, 8 etapów; jedna jawna rozbieżność) | PASS | Formularz pokazuje obie oceny; przy rozbieżności opcja „Jawna rozbieżność” (zrzut 09) |
| 10 | Odpowiedź drugiego asesora (asesor 2, 8 × „Potwierdzam zapis”) | PASS | „…potwierdzony przez drugiego asesora” w raporcie (zrzuty 10, 13) |
| 11 | Raport sesji u właściciela | PASS | Obaj asesorzy przy każdej kompetencji, z adresem konta (R3-AC-NAMES); „Brak braków: każda kompetencja ma dowód od obu asesorów w każdym etapie.”; „Kolejność finalistów to kolejność dodania do sesji — nie jest rankingiem.”; bez wyniku ogólnego i bez decyzji (zrzuty 11, 12, 13) |
| 12 | Jawna rozbieżność w raporcie | PASS | „Asesor 1 …: Zgodne z wymaganiami”, „Asesor 2 …: Powyżej wymagań”, „Jawna rozbieżność — obie oceny pozostają: …” (zrzut 12) |
| 13 | Eksport CSV (właściciel, sesja otwarta i po zamknięciu) | PASS | `/assessment-center/export` 200, `text/csv; charset=utf-8`, plik `skillcheck-assessment-center-<rekrutacja>-2026-12-18.csv`, wersja `ac-session-csv-v2`, kolumny: finalista, kompetencja, etap, asesor 1/2 i ich oceny, wynik i stan uzgodnienia, status sesji; nagłówek „Nie wylicza wyniku, nie tworzy rankingu…”; rozbieżność jako „rozbieżność” z obiema ocenami |
| 14 | Eksport CSV jako asesor 1 | PASS | 200; siebie widzi jako „Ty”, drugiego asesora z adresu konta |
| 15 | Zamknięcie sesji | PASS | „Sesja zamknięta · otwarta 18.12.2026, 08:32:35 · zamknięta 18.12.2026, 08:39:58”; raport nadal dostępny, formularzy zapisu brak (zrzut 14) |
| 16 | Pakiet nie jest zużywany przez sesję | PASS | Po zamknięciu w bazie `available=1`, `used=0` |
| 17 | Właściciel firmy A na stronie AC firmy B | PASS | 404 |

Zrzuty: `docs/checks/screens-r3-2026-12-18/` — `01-bez-pakietu-sesja-odmowa.png`,
`02-bez-pakietu-asesorzy-odmowa.png`, `03-sesja-planowanie.png`, `04-sesja-otwarta-asesorzy-przypisani.png`,
`05-asesor1-arkusz.png`, `06-asesor2-arkusz.png`, `07-asesor1-po-oddaniu.png`, `08-asesor2-porownanie.png`,
`09-asesor1-uzgodnienie.png`, `10-asesor2-potwierdzenie.png`, `11-raport-sesji-wlasciciel.png`,
`12-raport-jawna-rozbieznosc.png`, `13-raport-uzgodnienia-potwierdzone.png`, `14-sesja-zamknieta.png`.

## Błędy

Nie znaleziono błędów w kodzie. Zmian w kodzie nie ma.

Obserwacje (nie błędy, do ewentualnego osobnego kroku, bez decyzji tutaj):

- O1. Firma bez pakietu na ekranie sesji widzi komunikat od razu, a na ekranie pary asesorów widzi
  formularz „Przypisz asesorów” i dowiaduje się o braku pakietu dopiero po kliknięciu. Odmowa jest
  poprawna (baza nic nie zapisała), różni się tylko moment pokazania komunikatu.
- O2. Po udanym zapisie formularza strona od razu się odświeża i formularz znika, więc komunikat
  „Zapisano…” zwykle nie jest widoczny; wynik widać w treści strony. Działa poprawnie.

## Nie sprawdzano (NOT RUN)

- Druga próba (pierwsza praca, informacja zwrotna, poprawiona praca, dowód zmiany) i notatka eksperta
  na Preview — NOT RUN; objęte testem bazy SC-016a (PR #633).
- Zakup pakietu przez prawdziwy formularz Stripe w trybie testowym — NOT RUN: na Preview nie ma
  testowych kluczy Stripe (decyzja właściciela w audycie 18.12.2026). Pakiet nadano w bazie Preview
  tą samą funkcją, którą wywołuje opłacone zamówienie testowe.
- Analiza CV przez dostawcę AI — NOT RUN (brak klucza AI na Preview); użyto syntetycznego wyniku.

## Dane testowe dodane na Preview

Cztery konta `example.com`, dwie firmy „(test)” z rekrutacjami, troje fikcyjnych kandydatów
(Anna Finalistka, Bartosz Finalista, Cezary Bezpakietowy), dwie syntetyczne analizy CV z
zatwierdzeniem, dwa wpisy krótkiej listy, jedno testowe zamówienie pakietu AC (`mode='test'`, bez
Stripe), sesja AC (zamknięta) z 4 etapami, 8 parami arkuszy, 8 uzgodnieniami, ćwiczenie AC w firmie
B, cztery pobrania CSV w rejestrze eksportów. Wszystko fikcyjne, tylko Preview.
