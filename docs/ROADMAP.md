# SkillCheck — roadmapa (kolejność prac)

## Zasady tego pliku

1. **To jedyne źródło kolejności prac w tym repozytorium.** `AGENTS.md`, `CLAUDE.md`,
   `docs/BACKLOG.md` (archiwum) i kolejka w [#367](https://github.com/krzysztofsyska/skillcheck-core/issues/367)
   tylko na nie wskazują. Gdy coś się nie zgadza, obowiązuje ten plik.
2. **Kolejność, zakres, etapy i pozycje zmienia wyłącznie właściciel.** Agent nie dopisuje, nie
   usuwa i nie przestawia pozycji z własnej inicjatywy.
3. **Statusy aktualizuje wykonawca** w tym samym PR, który kończy albo zaczyna krok: status
   (DO ZROBIENIA / W TOKU / ZROBIONE / DO SPRAWDZENIA) i dowód (numer PR, plik). Wpisany status
   opisuje stan `integration` po scaleniu tego PR. Recenzent sprawdza, że status zgadza się
   z diffem. Status oznacza stan na `integration`, nie na produkcji.
4. **Decyzje właściciela** zapisujemy wyłącznie w [docs/DECYZJE.md](DECYZJE.md), jako dosłowne
   cytaty z datą. Tutaj zostaje tylko ich skutek.

Bramki bezpieczeństwa (migracje produkcyjne, sekrety, ustawienia, kasowanie danych, nowe koszty,
nowe realne wysyłki, polityka wydań #369, ścieżka płatności) są w `AGENTS.md`. Ten plik ich nie
definiuje; skutek decyzji z 19.11.2026 i 20.11.2026 (płatności na Stripe, voicebot do 50 zł/mies.)
jest tylko odnotowany w etapach poniżej, a reguły i cytaty są w `AGENTS.md` i `docs/DECYZJE.md`.

Statusy ustalono 17.11.2026 z kodu na `integration` (`7ebd063`) oraz z issue i PR.

## Etapy — cały SkillCheck

| Etap | Cel biznesowy | Gotowe, gdy | Gdzie |
|---|---|---|---|
| **1. Pierwsza sprzedaż** | firma kupuje FREE / PRESELEKCJĘ przez Stripe i dostaje raport | pierwsza prawdziwa płatność za PRESELEKCJĘ | repo `skillcheck-preselekcja`, jego [docs/ROADMAP.md](https://github.com/krzysztofsyska/skillcheck-preselekcja/blob/integration/docs/ROADMAP.md) |
| **2. WERYFIKACJA gotowa** | rekruter daje test kompetencji z shortlisty i dostaje rozszerzony raport | ścieżka R1 + R2 przechodzi na Preview, pakiet opisany na stronie (R4) | to repo: R1, R2, R4 |
| **3. Assessment Center gotowe** | firma prowadzi sesję finalistów z dwoma asesorami | ścieżka R3 przechodzi na Preview dla konta firmy z pakietem | to repo: R3 |
| **4. Później** | kalkulator wyceny i voicebot | — | to repo: R5, R6 |

Etap 1 nie blokuje etapów 2–3: oba repozytoria pracują równolegle. Kolejność w tym repozytorium
wyznacza lista „Kolejność funkcji” niżej.

## Kolejność funkcji

Wykonawca bierze pierwszy wolny krok z najwyższej pozycji, pomijając pozycje oznaczone CZEKA.

Ceny pakietów: [docs/cennik-2026-11-02.md](cennik-2026-11-02.md) (jedyne źródło liczb).

Kolejność ustalona w przeglądzie SC-000–SC-021 (26.11.2026, `docs/DECYZJE.md`): najpierw R0, potem
R1 (SC-014), R2 (SC-015), R3 (SC-016) i R7 (SC-019). R6 bez zmian. R8 i R9 idą równolegle,
z niższym priorytetem: może je brać osobna sesja wykonawcy, ale nie mogą blokować R0–R3 ani R7.
Przypisanie wszystkich numerów SC — w sekcji „Rejestr numerów SC” niżej.

### R0. Fundament i preselekcja CV w core — pełny test (SC-002–SC-010, od 26.11.2026)

Testy na Preview (`skillcheck-preview`) i danych fikcyjnych. Na produkcji tylko odczyt i testy
dymne publikatora; zmiany bazy produkcyjnej wyłącznie drogami z `AGENTS.md` (zasada dostępu 1): `db-migrate-production`
po zgodzie właściciela albo — tylko zmiany dodające — droga B (#491) w publikatorze. Kroki SC-005–SC-009 to jedna droga klienta: wgranie CV → analiza AI → zatwierdzenie →
ranking i shortlista → raport i pobranie.

| Krok | Gotowe, gdy | Status | Dowód |
|---|---|---|---|
| SC-002 — zgodność bazy: Preview, produkcja i kod (produkcja ma wszystkie migracje z `main` od 25.11.2026, zob. R7) | jest raport różnic (`docs/checks/`); każda różnica jest poprawiona albo opisana jako osobny krok; ponowne porównanie nie pokazuje rozbieżności | W TOKU (raport różnic: `docs/checks/sc002-db-parity-2026-11-26.md`; Preview wyrównana z kodem 27.11.2026: dograne 4 brakujące migracje, w tym zatwierdzanie wyników analizy CV, ponowne porównanie — każda migracja z kodu jest na Preview z identyczną treścią (`docs/checks/sc002b-preview-sync-2026-11-27.md`); zostają opisane pozostałości tylko na Preview (schemat `checkout` i 3 wpisy w rejestrze, do decyzji: usunąć czy zostawić); porównanie z produkcją na żywo NOT RUN — brak potwierdzonego połączenia tylko do odczytu) | PR #615, PR #625 |
| SC-004 — izolacja firm: dwie fikcyjne firmy, różne role, praca równoczesna | automatyczny test w stałym zestawie testów pokazuje, że żadna firma nie widzi ani nie zmienia ocen, historii i danych drugiej | ZROBIONE | PR #614: `tests/tenant-isolation-database.test.mjs` w `npm run test:db` (CI); lokalnie na PostgreSQL 16: nowy plik 10/10 podtestów (w tym dowód negatywny sprawdzający, że kontrola wykrywa wyciek) i cały `npm run test:db` 49/49 zielone |
| SC-005 + SC-006 — droga CV → wynik na ekranie dla ról: zarządzający, rekruter, tylko odczyt | test końcowy przechodzi na Preview; każda ocena ma uzasadnienie cytatem z CV; każda rola widzi i robi tylko to, co powinna | DO ZROBIENIA (analiza AI na Preview wymaga klucza dostawcy AI — zob. „Czeka na właściciela”) | — |
| SC-007 — brak podwójnego liczenia i oznaczanie starych wyników (po zmianach wgrywania wielu CV) | test: równoczesne próby i ponowienia zużywają limit raz; zmiana CV lub wymagań oznacza wynik jako nieaktualny | ZROBIONE | PR #616: test „SC-007” w `tests/cv-bulk-database.test.mjs` na pełnym łańcuchu migracji (test gotowy i zielony na PostgreSQL 16) |
| SC-003 — zgodność zapisu ocen z projektem (#4) | krótka lista zgodności i różnic w `docs/checks/`; różnice poprawione albo opisane jako osobne kroki | ZROBIONE (lista zgodności); SC-003a ZROBIONE (scalone PR #624; migracja 20261127120000 wgrana na produkcję 29.11.2026, `db-migrate-production` nr 20) | PR #622: `docs/checks/sc003-assessment-storage-2026-11-27.md` — 18 z 21 punktów zgodnych; ocena `verdict` zamiast `rating` opisana w projekcie, opis w `docs/database.md` poprawiony; brak historii poprawek człowieka per kryterium → osobny krok #621 (L3), zrobiony jako SC-003a: historia poprawek per kryterium — PR #624 (migracja 20261127120000, test w bazie zielony na PostgreSQL 16, 9 z 9 wyników node:test) |
| SC-008 — ranking i shortlista, także przy ocenie niepełnej lub nieaktualnej | test od ocenionych CV do zatwierdzonej shortlisty przechodzi; ocena niepełna lub nieaktualna jest wyraźnie oznaczona | ZROBIONE (test zielony lokalnie na PostgreSQL 16 z pełnym łańcuchem migracji, 25 z 25 testów; nie znaleziono błędu w kodzie aplikacji) | PR #617: test „SC-008 from assessed CVs…” w `tests/screening-ranking-database.test.mjs` |
| SC-009 — raport z preselekcji i pobranie pliku | test całej drogi przechodzi na Preview; przykładowy raport (zrzuty i plik w `docs/checks/`) wskazany w raporcie statusu do akceptacji właściciela | W TOKU (część bez klucza AI: test w bazie gotowy; wpis w rejestrze przy pobraniu CSV preselekcji scalony (PR #630, na `main` od promocji PR #631), migracja wgrana na produkcję 29.11.2026, `db-migrate-production` nr 20; zostaje przejście na Preview, które wymaga klucza dostawcy AI, i przykładowy raport do akceptacji właściciela) | PR #623: test „SC-009” w `tests/sc009-preselection-report-database.test.mjs` (`npm run test:candidate-report-db`) na pełnym łańcuchu migracji: właściwi kandydaci, oceny z uzasadnieniem i cytatem, oznaczenie oceny niepełnej, nieaktualnej i niezatwierdzonej, wpis w rejestrze przy pobraniu raportu kandydata, odmowa dla obcej firmy, osoby spoza firmy i niezalogowanej; znaleziona luka: plik CSV raportu preselekcji nie zapisuje wpisu w rejestrze pobrań (osobny krok L3: issue #628, PR #630 — migracja `20261127140000_sc009a_screening_report_export_audit.sql`, plik wydawany dopiero po zapisie wpisu; test `todo` zamieniony na prawdziwy, plus test, że obca firma nie zapisze ani nie odczyta wpisu; na `main`: PR #631) |
| SC-010 cz. A — zgody i usuwanie danych kandydata, bez wysyłania wiadomości | test na fikcyjnych kandydatach: zgody (kanały, godziny, historia) zapisane i respektowane; po żądaniu usunięcia danych nie ma w bazie, plikach CV, raportach i eksportach | ZROBIONE (zgody i historia zapisane i respektowane; po usunięciu nie ma danych w bazie, tekstach CV, raportach i eksportach; migracja 20261127130000 wgrana na produkcję 29.11.2026, `db-migrate-production` nr 20; godziny kontaktu egzekwuje test głosowy, nie ten) | PR #618, PR #626 |
| SC-001 — aplikacja się uruchamia, strona działa, jest połączenie z bazą | punkt w końcowym teście całej aplikacji przechodzi; bez osobnego zadania | DO ZROBIENIA (w końcowym teście) | — |

SC-010 cz. B (prawdziwe wysyłki wiadomości) — wstrzymane; termin powrotu wskaże właściciel (każda prawdziwa wysyłka wymaga jego zgody).

### R1. Test kompetencji dla kandydata (etap 2)

Rekruter wybiera dla rekrutacji: zatwierdza zadania sam albo testy generują się i wychodzą
automatycznie. W obu trybach test dostaje tylko kandydat z shortlisty (reguła R1, pilnowana w bazie).

Przegląd 26.11.2026: to SC-014. Gotowe, gdy test końcowy obu trybów (ręczny i automatyczny)
przechodzi od wysłania testu do wyniku u rekrutera i w raporcie. Następne kroki po R0.

| Krok | Status | Dowód |
|---|---|---|
| C1–C5 — dane, podejścia i limity, wydawanie dostępu, strona kandydata (za flagą), ocena człowieka z cytatami | ZROBIONE | PR #273 |
| C6 — AI układa wspólne zadanie, rekruter zatwierdza | ZROBIONE | PR #285, #291, #293, #296, #322, #326, #332, #358 |
| C6 — pytania indywidualne z luk w CV kandydata z shortlisty | ZROBIONE (podgląd, tylko odczyt) | PR #490, #507 |
| Reguła R1 w bazie | ZROBIONE | PR #273 |
| Tryb automatyczny w bazie (`auto_release`) | ZROBIONE | PR #291 |
| Przełącznik rekrutera „zatwierdzam sam” / „automatycznie” na ekranie | ZROBIONE | PR #497 |
| Automatyczne wysłanie testu kandydatowi w trybie automatycznym | W TOKU (dostęp bez kliknięcia rekrutera; realna wysyłka do kandydata nadal zamknięta) | PR #510, PR #517, PR #545 |
| Włączenie testu kompetencji w Preview i przejście całej ścieżki | W TOKU (strona kandydata na Preview działa: 26.11.2026 kandydat z linkiem przeszedł przez pośrednika wejście, rozpoczęcie, szkic i wysłanie odpowiedzi, kod jest jednorazowy, kryteriów oceny nie widać — po poprawkach z PR #602 i #603; 26.11.2026 krok 8b PASS: sekcja testu kompetencji widoczna na raporcie kandydata, na koncie testowym rekrutera w Preview; zostaje krok 3a — NOT RUN, bo na Preview brak klucza dostawcy AI, decyzja właściciela) | ścieżka ręczna przeszła w bazie Preview; zmienne: PR #599; kod przyczyny 503 w logu: PR #601; połączenie przez pooler: PR #602; kontrola uprawnień: PR #603; przejścia: `docs/checks/r1-preview-walk-2026-11-25.md`, `docs/checks/r1-preview-walk-2026-11-26.md` (PR #604), `docs/checks/r1-preview-walk-2026-11-26b.md` |

### R2. Rozszerzony raport kandydata, bez części głosowej (etap 2)

Przegląd 26.11.2026: to SC-015. Zostaje: po R1 jedna pełna próbna rekrutacja i raport FREE
i WERYFIKACJA (oceny, cytaty, historyczne wersje, uprawnienia, wydruk) wskazany w raporcie statusu
do akceptacji właściciela.

| Krok | Status | Dowód |
|---|---|---|
| A — opis raportu (CV, test, ćwiczenia, etapy) | ZROBIONE | PR #269, #498 |
| B — wymagania z CV | ZROBIONE | `lib/candidate-report.ts` |
| B — sekcja testu kompetencji | ZROBIONE | PR #496 |
| B — sekcje ćwiczeń i etapów rekrutacji (dane, ekran, wydruk A4) | ZROBIONE | PR #501, #505 |
| C — ekran raportu i wydruk A4 | ZROBIONE | PR #483 |
| D — eksport CSV z rejestrem dostępu, historia eksportów (raport i firma) | ZROBIONE | PR #476, #477, #482 |
| Przejście całego raportu na Preview na danych testowych | ZROBIONE (26.11.2026 na Preview: wymagania z CV, test kompetencji, ćwiczenia, etapy i decyzja, wydruk A4, CSV z rejestrem i historią, B1 i O1 — PASS jako rekruter; widok historii eksportów firmy jako właściciel firmy — PASS na osobnej firmie testowej, w tym brak danych obcych firm i komunikat dla rekrutera; NOT RUN: stronicowanie przy 100+ wpisach i wpis byłego członka firmy „former_member”) | sprawdzenie 18.11.2026; poprawka B1: PR #521; O1 (grupy „nieaktualny”) — PR #520; ponowne sprawdzenie B1 i O1: PR #524; przejście 26.11.2026: `docs/checks/r2-preview-walk-2026-11-26.md`, zrzuty w `docs/checks/screens-r2-2026-11-26/`; widok właściciela 26.11.2026: `docs/checks/r2-preview-walk-2026-11-26b.md`, zrzuty w `docs/checks/screens-r2-2026-11-26b/` (PR #607) |

### R3. Assessment Center — pełny przepływ (etap 3, issue #338)

Przegląd 26.11.2026: to SC-016, po R2. Gotowe, gdy jest zasada, kto może być asesorem, pełna sesja
z dwoma asesorami na fikcyjnych uczestnikach przechodzi od ćwiczeń do raportu, a konto bez pakietu
AC nie ma dostępu (konto z pakietem ma).

| Krok | Status | Dowód |
|---|---|---|
| Arkusze ćwiczeń i raport z dowodów | ZROBIONE | PR #272, #378 |
| Sesja finalistów: dwóch niezależnych asesorów, limit 10 osób, druga próba | ZROBIONE (za flagą `AC_PAIRED_SHEETS_PREVIEW`) | PR #434, #471 |
| Eksport CSV podsumowania sesji i rejestr pobrań | ZROBIONE | PR #480, #486 |
| Asesorzy pokazani z nazwy (etykieta, potem e-mail konta z tej samej firmy) | ZROBIONE | PR #500, #513 |
| Jawne braki dowodów w raporcie i CSV sesji | ZROBIONE | PR #508 |
| Testy równoczesnej pracy asesorów | ZROBIONE | PR #512 |
| Powiązanie z kontami firm, uprawnieniami i kupionym pakietem | W TOKU (konta i uprawnienia zrobione; sesję tworzy i otwiera tylko firma z opłaconym pakietem ASSESSMENT CENTER — pilnowane w bazie; SC-016b: brama pakietu także przy przypisaniu pary asesorów poza sesją, PR #637, migracja wgrana na produkcję 29.11.2026, `db-migrate-production` nr 20; zakup pakietu AC przez Stripe działa w trybie testowym; SC-016c: ekran pary asesorów pokazuje po polsku komunikat o braku pakietu AC zamiast ogólnego błędu — PR #641; zostaje uruchomienie płatności na żywo w R7) | PR #503, #554, #563, #637, #641; issue #338, #274, #283, #636; test końcowy SC-016a (dwóch asesorów, fikcyjni uczestnicy, dostęp tylko z pakietem; luka: pary R13 poza sesją bez bramy pakietu — zamyka SC-016b): PR #633, issue #632, `docs/checks/sc016a-ac-end-to-end-2026-11-27.md` |

### R4. Oferta na stronie (etap 2)

Zmiana treści strony; nie zmienia integracji płatności, przepływu zakupu, cen w katalogu ani stanów
zamówień.

| Krok | Status | Dowód |
|---|---|---|
| WERYFIKACJA i ASSESSMENT CENTER widoczne na stronie, z opisem i dopiskiem „nie można jeszcze kupić”, bez wzmianki o bocie | ZROBIONE | PR #489 |
| Gwarancja wyniku PRESELEKCJI w regulaminie i na stronie oferty | ZROBIONE | PR #494 (issue #492) |

### R5. Kalkulator wyceny (SC-PRICING-W1…W4)

Zamrożenie ścieżki płatności zdjęte 19.11.2026 (`docs/DECYZJE.md`). Ceny wyłącznie według `docs/cennik-2026-11-02.md`.

| Krok | Status | Dowód |
|---|---|---|
| W1 + W2 — audyt źródeł cennika i katalog cen w bazie | ZROBIONE | PR #265 |
| W2b — suwak liczby CV co 5 | ZROBIONE (za flagą PRICING_CV_SLIDER_ENABLED, domyślnie wyłączoną; serwer przy zamówieniu sprawdza liczbę CV: co 5, w granicach pakietu, zgodna z liczbą pakietów, inaczej odmowa z polskim komunikatem; przy włączonej fladze formularz zakupu wysyła też wybraną pulę CV, a odmowę serwera pokazuje po polsku; przy wyłączonej formularz działa jak dotąd) | PR #286 (część 1), część 2: PR #552, walidacja na serwerze: PR #574, formularz zakupu: PR #577 |
| W3, W4 — publiczny cennik z katalogu, za wyłączoną flagą | ZROBIONE (W3 i W4 za wyłączonymi flagami PRICING_PAID_OPTIONS_ENABLED i PRICING_PUBLIC_CATALOG_ENABLED; włączenie flag — decyzja właściciela, TAK/NIE z liczbami przed i po) | W3: PR #557, W4: PR #559 |

### R6. Voicebot — równolegle z R1–R3 (od 18.11.2026)

Przegląd 26.11.2026: SC-011 i SC-012 — budowa trwa bez zmian (korekta właściciela 26.11.2026,
22:10). SC-013 (ocena treści rozmów) zostaje wstrzymane.

Docelowo w każdym pakiecie: FREE 1 próbna rozmowa, PRESELEKCJA 10, WERYFIKACJA 10, ASSESSMENT CENTER 10;
po wykorzystaniu puli klient będzie mógł dokupić kolejne rozmowy — cena, wielkość dodatkowej puli,
ważność i sposób zakupu NIEUSTALONE (decyzja 20.11.2026, `docs/DECYZJE.md`). Pula z pakietu jest ważna
3 miesiące, jak pakiet CV. Limit kosztu 50 zł/mies. zostaje na czas testów; przed pokazaniem
voicebota klientom wraca do decyzji właściciela (przy 15 zł rezerwacji na rozmowę to ok. 3 rozmowy
miesięcznie łącznie, a pakiet ma 10). Limity rozmów i analiz
CV są odrębne; limity CV bez zmian. Do czasu, aż działa i właściciel zatwierdzi uruchomienie,
niewidoczny dla klientów.
Od 18.11.2026 prowadzony równolegle z R1–R3 (decyzja w `docs/DECYZJE.md`). Część dotykająca
katalogu pakietów jest odblokowana (19.11.2026). Płatny dostawca rozmów (Retell) dozwolony do 50 zł
miesięcznie, z limitem pilnowanym w aplikacji (decyzja 19.11.2026, `docs/DECYZJE.md`).

| Krok | Status | Dowód |
|---|---|---|
| Architektura i MVP rozmowy (dawne SC-011, SC-012) | W TOKU (sprawdzone 18.11.2026) | audyt PR #526, `docs/checks/r6-voice-audit-2026-11-18.md`: fundamenty działają tylko na sztucznym dostawcy i bazie testowej; brakuje migracji, webhooka, połączenia z Retell i ekranu (R6-1a…1e). R6-1a/1b: PR #527; R6-1b cz. 2: PR #530; R6-1c: PR #529; R6-1d: PR #528; R6-1c cz. 2: PR #531; R6-1c cz. 3: PR #533; R6-1c cz. 4: PR #534; R6-1c cz. 5: PR #535; R6-1c cz. 6: PR #536; R6-1c cz. 7: PR #539; R6-1c cz. 8: PR #540; transkrypt w podglądzie (#542): PR #543; R6-1e (webhook Retell w Preview, domyślnie wyłączony): PR #584; R6-1e cz. 2 (rola bazy dla webhooka, migracja): PR #585 |
| Podpięcie do limitów pakietów (FREE 1; PRESELEKCJA, WERYFIKACJA, AC po 10) | W TOKU (przyznanie puli przez operatora gotowe; sprawdzanie limitu, rezerwacja, rozliczenie i zwrot nieodbytej rozmowy gotowe i potwierdzone testem bazy, także przy równoległych zleceniach; pula z pakietu przyznawana automatycznie osobno dla każdego pakietu, bez podwójnego przyznania, oraz przygotowane, nieużywane miejsce na dokupione rozmowy — ważność puli 3 miesiące jak pakiet CV (decyzja 20.11.2026, 18:31) — w PR #553 (scalenie do `integration` zatwierdzone przez właściciela 20.11.2026, 18:31, po przeglądzie); poprawka: zakup kilku pakietów jedną płatnością lub jednym zamówieniem daje 10 rozmów za każdy pakiet (wcześniej 10 za całą płatność), bez podwójnego przyznania — PR #572; na ekranie rekrutera (tylko podgląd, niewidoczny dla klientów) przycisk zlecenia rozmowy pokazuje pozostałą pulę i jasny komunikat, gdy pula jest pusta albo miesięczny limit 50 zł blokuje nowe rozmowy — PR #573; poprawka: jeden pakiet WERYFIKACJA lub AC kupiony przez Stripe z dodatkowymi CV daje 10 rozmów (nie 20) i jest liczony jako ten pakiet, nie jako PRESELEKCJA — PR #586; zostaje: rezerwacja i prawdziwe zlecenie rozmowy z tego ekranu, gdy właściciel otworzy prawdziwe rozmowy, oraz zakup dodatkowych rozmów po decyzji o cenie) | PR #532, PR #544, PR #553, PR #572, PR #573, PR #586 |

### R7. Płatności Stripe w tym repozytorium (od 19.11.2026)

Decyzja 19.11.2026 (`docs/DECYZJE.md`): Stripe zamiast Przelewy24, to samo konto KTIG Consulting co
`skillcheck-preselekcja`. Prawdziwe pieniądze dopiero po wpisaniu kluczy na żywo przez właściciela.

Przegląd 26.11.2026: to SC-019. Sklep WERYFIKACJI i ASSESSMENT CENTER zostaje w core (korekta
właściciela 26.11.2026, 22:10); bez połączenia ze sklepem `skillcheck-preselekcja`. Gotowe, gdy na
fikcyjnej firmie przechodzi: zakup (tryb testowy Stripe) → zapłata → otwarty właściwy pakiet
i limity → wykorzystanie; bez zakupu dostępu nie ma.

| Krok | Status | Dowód |
|---|---|---|
| Zdjęcie `PAYMENT_PATH_FREEZE` z publikatora (`.github/workflows/auto-release.yml`) i testów polityki wydań | ZROBIONE (zamrożenie usunięte w całości: `PAYMENT_PATH_FREEZE` i `PAYMENT_CONTENT_FREEZE`; zostaje tylko blokada kodu, który rusza pieniądze lub faktury — `PAYMENTS`; na `main` od promocji PR #566, 21.11.2026) | kod: PR #564, zasady: PR #565, na `main`: PR #566 |
| Zakup PRESELEKCJI, WERYFIKACJI i ASSESSMENT CENTER przez Stripe Checkout (wzór: `skillcheck-preselekcja`), ceny z `docs/cennik-2026-11-02.md`, domyślnie wyłączony do czasu kluczy | W TOKU (PRESELEKCJA w całych pakietach po 60 CV, WERYFIKACJA i ASSESSMENT CENTER po jednym pakiecie; tylko tryb testowy, domyślnie wyłączone; opłacony pakiet AC pozwala utworzyć sesję AC; wygasła, nieopłacona sesja płatności zamyka zamówienie bez przyznania pakietu i firma może kupić ponownie — PR #578 (migracja wgrana na produkcję 25.11.2026, `db-migrate-production` nr 19); adres płatności Stripe z fragmentem `#…` przyjmowany (poprawka Codex P1 z #566) — PR #580; dopłata za CV ponad pulę bazową dla WERYFIKACJI i ASSESSMENT CENTER (co 5 CV, do 150 CV, 0,16 zł netto za każde dodatkowe CV, np. WERYFIKACJA 100 CV = 622,87 zł) działa za flagą PRICING_CV_SLIDER_ENABLED w trybie testowym — PR #581 (migracja wgrana na produkcję 25.11.2026, `db-migrate-production` nr 19); zamówienie, którego sesja Stripe wygasła, zanim aplikacja zdążyła ją zapisać (utracona odpowiedź Stripe), też się zamyka bez przyznania pakietu i nie blokuje kolejnego zakupu (poprawka Codex P2 z #566) — PR #582; test kompetencji tylko z pakietem WERYFIKACJA lub ASSESSMENT CENTER (SC-019b) — PR #639 (migracja wgrana na produkcję 29.11.2026, `db-migrate-production` nr 20); bez faktur) | PR #556, #563, #578, #580, #581, #582, #583; test końcowy SC-019a: PR #635 |
| Prawdziwe płatności Stripe (konto KTIG), faktura VAT z Fakturowni po opłaceniu i faktura korygująca po zwrocie (istniejące zmienne `FAKTUROWNIA_*`), zapis `STRIPE_WEBHOOK_SECRET` w Vercelu przez sesję wykonawcy tylko dla tego zadania (decyzja właściciela 20.11.2026, 18:29, punkt 5, `docs/DECYZJE.md`) | W TOKU (kod w PR #591, na `main` od promocji PR #594 (21.11.2026): prawdziwe płatności tylko za PRESELEKCJĘ, na skillcheck.pl, przy włączonej sprzedaży `SC19_PACKAGES_ENABLED` i działającej Fakturowni; WERYFIKACJA i ASSESSMENT CENTER za prawdziwe pieniądze „wkrótce”; jedna faktura VAT na płatność, bez faktury za zakup kontrolny KTIG; faktura korygująca po zwrocie; zwrot nie zmniejsza puli CV automatycznie; jednorazowy endpoint konfiguracji Stripe; panel operatora pokazuje faktury i korekty do sprawdzenia oraz opłacone zamówienia bez faktury — PR #597; migracje wgrane na produkcję przez właściciela 25.11.2026 (uruchomienie `db-migrate-production` nr 19, produkcja ma wszystkie 112 migracji z `main`); zostaje: wpisanie sekretu webhooka, włączenie sprzedaży) | PR #591, #594, #597, #599 |
| Usunięcie kodu Przelewy24 | ZROBIONE (część 1: kod płatności, trasy, panel operatora i ekran zakupu bez Przelewy24; cz. 2 (teksty stron): PR #567 — teksty stron publicznych i kalkulatora mówią o Stripe; cz. 3 (dokumenty prawne): PR #570 — regulamin i polityka prywatności nazywają Stripe, wersja zgody r4, także w wersji .docx; archiwalne dokumenty P24 w `docs/` oznaczone jako nieaktualne: PR #571; cz. 4 (komponent zakupu): PR #575 — usunięte martwe gałęzie Przelewy24 w komponencie zakupu (sandbox, kody P24, tekst PayPro); cz. 5 (CI): PR #576 — usunięte wpisy nieistniejących plików Przelewy24 z workflow płatności; cz. 6 (polityka prywatności § 6 — Stripe wśród dostawców poza EOG, także w .docx): PR #579; testy pilnujące, że kod Przelewy24 nie wraca, zostają) | PR #562, PR #567; dokumenty prawne: PR #570; dokumentacja archiwalna: PR #571; komponent zakupu: PR #575; CI: PR #576; polityka prywatności § 6: PR #579 |
| Limit kosztu rozmów voicebota 50 zł miesięcznie w aplikacji (blokada nowych rozmów i powiadomienie właściciela) | W TOKU (blokada w bazie i alert dla właściciela w bazie; każda rozmowa rezerwuje 15 zł, czyli jej najwyższy możliwy koszt, więc limitu nie da się przekroczyć także bez rozliczenia rzeczywistych kosztów — przy obecnej rezerwie mieszczą się 3 rozmowy w miesiącu; usunięcie danych kandydata nie zmienia miesięcznej sumy; rzeczywisty koszt rozmowy z webhooka Retell (call_analyzed, przeliczony po stałym kursie 4,50 zł/USD) zastępuje rezerwę raz na rozmowę, a koszt wyższy niż rezerwa blokuje resztę miesiąca; alert dla właściciela jest widoczny w panelu operatora „Koszty AI i marża” razem z limitem, kosztem od początku miesiąca i informacją, czy nowe rozmowy są wstrzymane (PR #568); zostaje zewnętrzne powiadomienie (e-mail) — to nowa prawdziwa wysyłka i wymaga zgody właściciela) | PR #558, PR #561, PR #568 |

### R8. White-label — SkillCheck pod marką klienta (SC-020, issue #21; równolegle, niższy priorytet)

Nie przepisywać istniejącego kodu. Bez nowych kosztów (domeny testowe tylko darmowe lub już
posiadane; inaczej pytanie do właściciela). Wycena — decyzja właściciela, poza tym repozytorium.

| Krok | Gotowe, gdy | Status | Dowód |
|---|---|---|---|
| Dwie fikcyjne firmy z własnym logo, kolorami, raportem i adresem strony na Preview | test końcowy dwóch marek przechodzi: każda firma widzi tylko swoją markę i swoje dane | W TOKU (automatyczny test dwóch fikcyjnych marek gotowy i zielony na PostgreSQL 16 — baza i prawdziwy serwer aplikacji: każda firma na swoim adresie widzi tylko swoje logo, kolory, raport i dane, w tym dowód negatywny, że kontrola wykrywa wyciek; wycieku nie wykryto; przejście na samym Preview NOT RUN — adres strony klienta wymaga prawdziwej domeny ustawionej w DNS, a darmowej lub posiadanej domeny testowej nie ma) | issue #627, PR #629: `tests/white-label-two-brands-database.test.mjs` w `npm run test:white-label-db`, `tests/white-label-two-brands-http.test.mjs` w `npm run test:white-label-http` (CI) |
| Instrukcja uruchomienia dla nowego klienta (co klient ustawia w swojej domenie) | plik w `docs/` | ZROBIONE (plik `docs/white-label-uruchomienie.md`, scalone PR #620; rekord TXT, weryfikacja, marka, kroki operatora; niezaimplementowane i niepotwierdzone punkty opisane w pliku, m.in. CNAME/A i dodanie domeny w Vercel po stronie właściciela (produkcja) / operatora (Preview), wysyłka z domeny klienta) | PR #620 |

### R9. Kontrola kosztów AI i wybór modelu (SC-021, issue #81; równolegle, niższy priorytet)

| Krok | Gotowe, gdy | Status | Dowód |
|---|---|---|---|
| Test na dwóch fikcyjnych firmach na Preview: koszt każdego zlecenia, limity budżetu, ostrzeżenie, rozdzielenie budżetów, wybór modelu | test końcowy przechodzi; policzone koszty różnią się od rachunku dostawcy AI o mniej niż 5% | DO ZROBIENIA (wymaga klucza dostawcy AI na Preview — zob. „Czeka na właściciela”) | — |
| Włączenie na produkcji przed pierwszą płatną sprzedażą | mechanizm włączony; zmiana ustawień produkcji tylko za zgodą właściciela | DO ZROBIENIA | — |

## Wstrzymane do pierwszej sprzedaży

Nie podejmować i nie proponować (warunek powrotu w nawiasie): SC-017 Quality of Hire (rozpoczęta
sprzedaż i realne dane z rekrutacji klientów); SC-018 talent pool (zrobione R0 SC-010 cz. A
i działające R0–R3); SC-013 analiza treści rozmów (do pierwszej sprzedaży); SC-010 cz. B prawdziwe
wysyłki wiadomości (termin wskaże właściciel); chatbot informacyjny (SC-022).

## Rejestr numerów SC (przegląd 26.11.2026)

| SC | Gdzie | Stan decyzji |
|---|---|---|
| SC-000 | — | numer pusty („nieodnalezione”), bez zadań |
| SC-001 | R0 (końcowy test) | bez osobnego zadania |
| SC-002–SC-010 cz. A | R0 | teraz, najpierw |
| SC-010 cz. B | Wstrzymane | termin powrotu wskaże właściciel |
| SC-011, SC-012 | R6 | budowa trwa |
| SC-013 | Wstrzymane | do pierwszej sprzedaży |
| SC-014 / SC-015 / SC-016 | R1 / R2 / R3 | teraz, po R0, w tej kolejności |
| SC-017, SC-018 | Wstrzymane | warunki wyżej |
| SC-019 | R7 | sklep w core |
| SC-020 / SC-021 | R8 / R9 | równolegle, niższy priorytet |

## Poza tym repozytorium

Sprzedaż FREE i PRESELEKCJI oraz Stripe: `krzysztofsyska/skillcheck-preselekcja` (etap 1).
W `skillcheck-core` zamrożenie ścieżki płatności zdjęte 19.11.2026 — zob. R7.

## Utrzymanie wydań

Tylko otwarte zadania, bez których gotowa funkcja nie może wejść na produkcję.

| Zadanie | Status | Dowód |
|---|---|---|
| [#369](https://github.com/krzysztofsyska/skillcheck-core/issues/369) — polityka wydań i automatyczny publikator | W TOKU (publikator działa, issue otwarte) | `.github/workflows/auto-release.yml` |
| [#461](https://github.com/krzysztofsyska/skillcheck-core/issues/461) — wdrożenie screening-worker razem z wydaniem; do końca obowiązuje bramka `WORKER_DEPLOY_REQUIRED` | W TOKU (etap 1 scalony; etap 2 czeka na token `SUPABASE_ACCESS_TOKEN` w środowisku `agent-control` — w przebiegu `auto-release` 47411736202 z 04.12.2026 był pusty — i na jedno prawdziwe, potwierdzone wdrożenie) | PR #465 |
| [#491](https://github.com/krzysztofsyska/skillcheck-core/issues/491) — publikator sam wgrywa bezpieczne migracje (droga B) | W TOKU (publikator scalony; droga B wpisana do `AGENTS.md`, zasada dostępu 1; sekrety i środowiska — niżej; w przebiegu `auto-release` 47411736202 z 04.12.2026 `AUTO_MIGRATE_EXECUTOR=false`) | PR #499; instrukcja: `docs/release/backup-drill-auto-migrate-konfiguracja.md` |

## Porządki przyspieszające pracę (17.11.2026)

| Zadanie | Status | Dowód |
|---|---|---|
| J3 — usunięcie starego automatu z czasów Cursora (`tools/agent-pipeline`, workflowy `agent-*.yml`, `.cursor/rules`, polecenia dla Cursora w `docs/`); instrukcje AGENTS/CLAUDE już uporządkowane w tym PR | ZROBIONE (po scaleniu PR #514) | PR [#514](https://github.com/krzysztofsyska/skillcheck-core/pull/514): usunięte 116 plików starego kontrolera; zostały tylko pliki używane przez `checks.yml`, `agent-gates.yml`, `sales-release-scope.yml` i `auto-release.yml` |

## Kolejka: zadania wykonawcy i blokady właściciela (stan 05.12.2026)

Dwie osobne listy. Wykonawca kończy przebieg statusem NO-OP tylko wtedy, gdy w pierwszej liście nie
ma pozycji możliwej do wykonania. Pozycja z drugiej listy nie usprawiedliwia NO-OP, jeżeli w pierwszej
coś zostało. Obie listy wskazują wyłącznie pozycje już opisane wyżej (R0–R9, „Utrzymanie wydań”);
nie dodają nowego zakresu.

### Zadania wykonawcy — bez udziału właściciela

| Zadanie | Pozycja | Co zrobić | Gdzie szczegóły |
|---|---|---|---|
| Brakujące przejścia raportu na Preview | R2 | dwa punkty NOT RUN z 26.11.2026: stronicowanie historii eksportów przy 100+ wpisach oraz wpis byłego członka firmy („former_member”); dane testowe na `skillcheck-preview` | `docs/checks/r2-preview-walk-2026-11-26.md` |
| Porównanie bazy produkcji z kodem na żywo | R0 SC-002 | porównanie tylko do odczytu (Supabase MCP `read_only=true`, AGENTS.md zasada 2); dowód: 29.11.2026 `db-migrate-production` nr 20 wgrał 5 ostatnich migracji, w repozytorium jest 117 plików migracji | `docs/checks/sc002-db-parity-2026-11-26.md` |
| Pozostałości tylko na Preview (schemat `checkout`, 3 wpisy w rejestrze) | R0 SC-002 | zostawić bez zmian (zalecenie raportu: bez działania) i zapisać to w dowodzie SC-002; zgoda właściciela potrzebna dopiero, gdyby ktoś proponował usunięcie | `docs/checks/sc002b-preview-sync-2026-11-27.md` |
| Przygotowanie testu końcowego SC-005/006 i SC-009 do uruchomienia jednym poleceniem po wpisaniu klucza AI | R0 | scenariusze, konta testowe trzech ról, fikcyjne CV; bez wywołań AI do czasu klucza | `docs/release/preview-openai-testy.md` |
| Migracje rotacji `request_secret_current` (dwa pliki, osobne PR, L3) | #420 | najpierw sprawdzenie obecności (bez odczytu wartości); potem pliki wg procedury; wgrywa je droga A po zgodzie właściciela | `docs/release/rotacja-request-secret-420.md` |
| Weryfikacja po ustawieniu sekretów drogi B, próby kopii i tokenu Supabase | #491, #461 | odczyt logów przebiegów `backup-restore-drill` i `auto-release` (bez wartości sekretów); #461 etap 2 dopiero po jednym prawdziwym, potwierdzonym wdrożeniu workera | `docs/release/backup-drill-auto-migrate-konfiguracja.md` |

### Rzeczywiste blokady właściciela

Tylko to, czego agent nie może zrobić według `AGENTS.md` i `CLAUDE.md` (sekrety, ustawienia, nowe
koszty, zgody na migracje drogą A, realne wysyłki). Wszystkie kroki „przy komputerze” są zebrane tak,
żeby dało się je zrobić w jednym posiedzeniu.

| Sprawa | Dlaczego właściciel | Co odblokowuje | Instrukcja |
|---|---|---|---|
| Ograniczenie środowisk `auto-migrate`, `backup-drill`, `agent-control` do gałęzi `main`, potem sekrety: `BACKUP_DRILL_DATABASE_URL`, `SUPABASE_ACCESS_TOKEN`, `AUTO_MIGRATE_DATABASE_URL` | ustawienia repozytorium i sekrety produkcji (zasady 3 i 5) | nocna próba odtworzenia kopii; dowód świeżej kopii; droga B (#491); warunek #461 etap 2 | `docs/release/backup-drill-auto-migrate-konfiguracja.md` |
| Klucz OpenAI dla Preview z limitem kosztu | nowy koszt i sekret | R0 SC-005/006, SC-009, R1 krok 3a, R9 | `docs/release/preview-openai-testy.md` |
| Zatwierdzenie dwóch migracji rotacji `request_secret_current` w `production-approval` (po ich przygotowaniu) | migracja zmieniająca dane — tylko droga A | zamknięcie #420 | `docs/release/rotacja-request-secret-420.md` |
| Akceptacja przykładowych raportów | odbiór produktu przez właściciela | R0 SC-009 (po kluczu AI), R2 | raport statusu |
| Start prawdziwych płatności: polecenie startu, klucze na żywo Stripe, włączenie sprzedaży `SC19_PACKAGES_ENABLED` | płatności na żywo i ustawienia produkcji (sekret webhooka może wpisać wykonawca wyłącznie na polecenie właściciela, AGENTS.md) | R7, R3 zakup AC | R7 w tym pliku |
| Adres dla testu white-label: subdomena posiadanej domeny (bez kosztu) albo nowa domena (koszt) | ustawienie DNS domeny produkcyjnej lub nowy koszt | R8 przejście na Preview | `docs/white-label-uruchomienie.md` |
| Prawdziwe rozmowy voicebota (klucz dostawcy rozmów) i e-mail o przekroczeniu limitu 50 zł | sekret, nowa realna wysyłka | R6, R7 limit kosztu | R6, R7 w tym pliku |
| Włączenie flag cennika (W3, W4, suwak) i kontroli kosztów AI na produkcji | ustawienia produkcji, ceny widoczne klientom | R5, R9 krok 2 | R5, R9 w tym pliku |

Nie są już blokadą (zrobione): rotacja hasła bazy produkcyjnej (#420, 16.11.2026, sprawdzona
przebiegiem `db-migrate-production` 43919976736) — nie powtarzać; migracje z 27.11.2026 (SC-003a,
SC-010 cz. A, SC-009a, SC-016b, SC-019b) — wgrane 29.11.2026 (`db-migrate-production` nr 20).
