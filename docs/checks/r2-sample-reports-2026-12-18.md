# R2 — przykładowe raporty kandydata FREE i WERYFIKACJA z Preview (18.12.2026)

Zadanie SC-015a (issue #655, `docs/ROADMAP.md` R2): przygotować do pokazania właścicielowi dwa przykładowe
raporty kandydata — dla firmy **bez** pakietu otwierającego test kompetencji („FREE”) i dla firmy **z**
pakietem, w którym kandydat ma test kompetencji, ćwiczenie i etapy („WERYFIKACJA”). Z każdego: wydruk A4
(PDF), plik CSV i zrzuty ekranu.

Tylko dane fikcyjne i tylko Preview. Bez nowej analizy AI (na Preview nie ma klucza dostawcy AI) — raporty
pokazują analizy CV zrobione wcześniej na fikcyjnych CV. Nikomu nic nie wysłano, produkcji nie dotykano,
ustawień Vercel nie zmieniano, wartości sekretów nie czytano.

**Wynik: oba raporty gotowe do obejrzenia. Wszystkie sprawdzone kroki PASS. Jedna różnica wobec opisu
zadania (U1 niżej): raport FREE nadal pokazuje nagłówek „Test kompetencji” z tekstem „Kandydat nie ma
jeszcze testu kompetencji w tej rekrutacji.” — kod nie ukrywa tej sekcji firmie bez pakietu.**

## Pliki do obejrzenia

Katalog `docs/checks/sample-reports-r2-2026-12-18/` (razem ok. 1,5 MB):

| Plik | Co to jest |
|---|---|
| `weryfikacja-raport-a4.pdf` | Raport WERYFIKACJA, wydruk A4, 6 stron |
| `weryfikacja-raport.csv` | Raport WERYFIKACJA, plik CSV (UTF-8, separator `;`) |
| `weryfikacja-01-raport-gora.png` | Góra raportu: nagłówek, zastrzeżenie, przyciski, podsumowanie |
| `weryfikacja-02-test-kompetencji.png` | Sekcja „Test kompetencji”: test czekający na ocenę i test oceniony przez człowieka z cytatami |
| `weryfikacja-03-cwiczenia.png` | Sekcja „Ćwiczenia” |
| `weryfikacja-04-etapy-i-decyzja.png` | Sekcja „Etapy rekrutacji”, historia przesunięć i decyzja rekrutera |
| `free-raport-a4.pdf` | Raport FREE, wydruk A4, 5 stron |
| `free-raport.csv` | Raport FREE, plik CSV |
| `free-01-raport-gora.png` | Góra raportu FREE |
| `free-02-test-kompetencji.png` | Sekcja „Test kompetencji” w raporcie FREE (pusta) i dalsze sekcje |

Zrzuty: Chromium (Playwright), widok 1280×900, skala 2 (ostre na telefonie), zmniejszona paleta kolorów,
żeby pliki były małe. PDF: `page.pdf` widoku wydruku (`media: print`), format A4 — to samo, co daje
przycisk „Drukuj / zapisz PDF”.

## Na czym

- Preview gałęzi `integration`, projekt Vercel `skillcheck-core`: wdrożenie
  `dpl_HxdrhkS3HWRoVHCi9MNakT8NqW78` (`skillcheck-core-jb3p1cl34-krzysztofs-projects-b7ce87b5.vercel.app`),
  commit `1fb5a8bfeb2eb1c8557a015da0121314f38c5019` (PR #652), stan READY. Dostęp do chronionego Preview
  przez tymczasowy link tylko do tego wdrożenia Preview (nie zapisany w repozytorium).
- Baza `skillcheck-preview` (`orbyscrupgnupifzlqxp`).
- Dwa nowe konta testowe z rolą `recruiter` (osobne, żeby nie ruszać kont używanych przez inne sesje):
  `r2-sample-weryfikacja@example.com` w firmie „Spacer MVP Sp. z o.o. (test)” i
  `r2-sample-free@example.com` w firmie „Firma Testowa 3 (prawdziwe AI)”. Hasło wylosowane, trzymane
  tylko w pamięci sesji; po zakończeniu hasła obu kont zastąpiono nową losową wartością, której nikt nie zna.

| Próbka | Firma | Pakiet w bazie Preview | Rekrutacja | Zgłoszenie |
|---|---|---|---|---|
| WERYFIKACJA | Spacer MVP Sp. z o.o. (test) | `package:ASSESSMENT_CENTER` (otwiera test tak samo jak WERYFIKACJA) | „Rekrutacja: specjalista ds. raportowania” | `2538530f` — fikcyjna kandydatka A z przejść 26.11 |
| FREE | Firma Testowa 3 (prawdziwe AI) | brak pakietu WERYFIKACJA i AC | „Test prawdziwej analizy AI (10 CV)” | `71ba7aa3` — fikcyjny kandydat z paczki testowych CV |

Raport nie zależy od nazwy pakietu: test kompetencji otwiera pakiet WERYFIKACJA albo ASSESSMENT CENTER
(decyzja 27.11.2026, migracja `20261127170000`). Firmie Spacer MVP nie dopisywano drugiego pakietu, żeby
nie zmieniać danych, na których pracują inne przejścia.

## Wyniki

| Krok | Wynik | Co widać |
|---|---|---|
| Logowanie obu kont testowych | PASS | Przekierowanie na `/dashboard`. |
| Raport WERYFIKACJA otwiera się | PASS | 200. Nagłówek, zastrzeżenie „nie jest decyzją o zatrudnieniu i nie zawiera wyniku ogólnego”, stopka. |
| WERYFIKACJA — wymagania z CV | PASS | 2 konieczne (oba potwierdzone cytatem z pozycją w CV), 3 nieoznaczone, 1 dodatkowe; przy braku informacji „Czego brakuje” i pytanie na rozmowę. |
| WERYFIKACJA — test kompetencji | PASS | Dwa testy: „Odpowiedź oddana — czeka na ocenę rekrutera” oraz „Ocenione przez człowieka · wersja oceny 1”, rola oceniającego i czas (Warszawa), „Kryteria z cytatem z odpowiedzi: 2 z 2”, poziom, opis z rubryki i cytat z odpowiedzi. Bez wyniku zbiorczego. |
| WERYFIKACJA — ćwiczenia | PASS | Ćwiczenie z obserwacją: „Niepełne dowody”, kto i kiedy, „1 z 2” kryteriów z notatką, przy braku notatki „To nie jest niska ocena”. Widać też 4 nieocenione ćwiczenia „Etap 1–4” z sesji AC z 7.12 (dane innego przejścia). |
| WERYFIKACJA — etapy i decyzja | PASS | „Ćwiczenie AC (aktualny)”, historia dwóch przesunięć z rolą i czasem, decyzja „Kolejny etap” z uzasadnieniem i historią. |
| Raport FREE otwiera się | PASS | 200. Ten sam układ; wymagania z CV z cytatami, „Częściowo potwierdzone”, „Oczekuje na sprawdzenie przez człowieka”, „Brak informacji w CV” z pytaniem na rozmowę. |
| FREE — test kompetencji | UWAGA (U1) | Sekcja jest, z tekstem „Kandydat nie ma jeszcze testu kompetencji w tej rekrutacji.” Opis zadania zakładał raport FREE bez tej sekcji. |
| Wydruk A4 (oba) | PASS | PDF A4: WERYFIKACJA 6 stron, FREE 5 stron. W PDF nie ma: „Drukuj / zapisz PDF”, „Pobierz CSV”, „Historia eksportu”, „Oceń odpowiedź”, „Otwórz ćwiczenie”, „Etapy oceny”, „Dalsze kroki”; jest stopka „Decyzję podejmuje rekruter”. Bez adresów stron i linków dostępu. |
| Eksport CSV (oba) | PASS | `skillcheck-raport-kandydata-<zgłoszenie>.csv`, UTF-8 z BOM, `;`, wymagania w grupach Konieczne / Nieoznaczone / Dodatkowe z cytatami i pozycją. Jak dotąd CSV obejmuje tylko część z CV (obserwacja O2 z 26.11). Każde pobranie zapisało wpis w rejestrze eksportu. |
| Brak danych osobowych | PASS | W PDF, CSV i na zrzutach nie ma imienia, nazwiska, e-maila ani telefonu kandydata (sprawdzone wyszukiwaniem w tekście PDF/CSV i oglądem zrzutów). Raport pokazuje tylko skrót numeru zgłoszenia; oceniający opisani rolą. Cytaty pochodzą z fikcyjnych CV. |
| Błędy w konsoli przeglądarki | PASS | Tylko zablokowany przez CSP skrypt paska Vercel (`vercel.live`) — nie dotyczy aplikacji. |
| Odmowa wydania testu na ekranie firmy FREE | NOT RUN | Wymaga kandydata na shortliście i zatwierdzonego zadania testu w firmie bez pakietu; takich danych na Preview nie ma, a ułożenie zadania potrzebuje AI. Odmowę (`PT402`, „Test kompetencji jest dostępny w pakiecie WERYFIKACJA lub ASSESSMENT CENTER.”) sprawdza test bazy `tests/competency-package-gate-database.test.mjs` (PR #639). |

## Uwagi do decyzji (nie błędy w działaniu)

- **U1 — sekcja testu w raporcie FREE.** Kod pokazuje sekcję „Test kompetencji” każdej firmie, gdy test jest
  włączony w środowisku (tak opisuje `docs/sc-015-extended-candidate-report.md`), bez sprawdzania pakietu.
  Firma bez pakietu widzi więc „Kandydat nie ma jeszcze testu kompetencji w tej rekrutacji.”, co może
  sugerować, że test da się wysłać. Propozycja (mała zmiana, osobny krok): dla firmy bez pakietu WERYFIKACJA
  lub AC ukryć sekcję albo pokazać zdanie „Test kompetencji jest dostępny w pakiecie WERYFIKACJA lub
  ASSESSMENT CENTER.” (ten sam tekst co przy odmowie). Rekomendacja: pokazać to zdanie — firma wie, co
  zyska w wyższym pakiecie, a raport nie udaje pustego testu.
- **U2 — ćwiczenia w raporcie FREE.** W firmie FREE są dwa nieocenione ćwiczenia „Test R2: prezentacja raportu
  miesięcznego” z wcześniejszego przejścia; sekcja „Ćwiczenia” je pokazuje. To dane testowe, nie błąd; przy
  decyzji o U1 warto ustalić, czy sekcja ćwiczeń też ma zależeć od pakietu.
- **U3 — CSV** nadal zawiera tylko część z CV (bez testu, ćwiczeń i etapów), jak w obserwacji O2 z 26.11.
  To nie jest warunek R2.

## Dane testowe dodane na Preview

Dwa konta `r2-sample-weryfikacja@example.com` i `r2-sample-free@example.com` (rola `recruiter`, hasła
nieznane po zakończeniu), po dwa wpisy w rejestrze eksportu CSV dla każdego z dwóch zgłoszeń. Żadnej
analizy, oceny, pakietu ani etapu nie dodano ani nie zmieniono.

## Co zostaje

- Akceptacja przykładowych raportów przez właściciela (zamyka R2).
- Decyzja o U1 (ukryć sekcję testu czy pokazać zdanie o pakiecie) — drobna zmiana tekstu, do wykonania
  jako osobny krok po akceptacji.
