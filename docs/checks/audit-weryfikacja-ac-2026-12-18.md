# Audyt: czego brakuje do WERYFIKACJI i ASSESSMENT CENTER (18.12.2026)

Tylko dokument. Bez zmian w kodzie, bazie, ustawieniach i na produkcji. Stan: `origin/integration`
(`e8d9335`). Źródła: `docs/ROADMAP.md` (R1, R2, R3, R7), `docs/DECYZJE.md`,
`docs/cennik-2026-11-02.md`, `docs/checks/` (przejścia R1/R2, SC-016a, SC-019a), kod i testy.

Oznaczenia:
- **ZROBIONE** — jest w kodzie na `integration`, z dowodem (PR, plik, test).
- **DO ZROBIENIA TERAZ** (MISSING-DOABLE) — da się zrobić bez sekretów, klucza AI, produkcji,
  prawdziwych wysyłek, prawdziwych płatności i nowych kosztów.
- **CZEKA NA WŁAŚCICIELA** (BLOCKED) — potrzebna konkretna decyzja właściciela.

W tym audycie nie uruchamiałem żadnych testów: wszystkie wyniki testów poniżej pochodzą z opisów
PR i plików w `docs/checks/`; moje własne uruchomienia — **NOT RUN**.

## 1. WERYFIKACJA — test kompetencji (R1 / SC-014)

Gotowe, gdy (ROADMAP): test końcowy obu trybów (ręczny i automatyczny) przechodzi od wysłania testu
do wyniku u rekrutera i w raporcie.

| Kryterium | Stan | Dowód / co dokładnie brakuje |
|---|---|---|
| Wspólne zadanie układane przez AI, rekruter zatwierdza (tryb ręczny) — kod | ZROBIONE | PR #285, #291, #293, #296, #322, #326, #332, #358; testy `tests/exercise-ai-*.test.mjs` (atrapa AI) |
| To samo na Preview z prawdziwym AI (krok 3a) | CZEKA NA WŁAŚCICIELA | NOT RUN w `docs/checks/r1-preview-walk-2026-11-26b.md`: na Preview brak klucza dostawcy AI. Decyzja: klucz AI na Preview (nowy koszt) |
| Pytania indywidualne z luk w CV kandydata | ZROBIONE jako podgląd dla rekrutera | PR #490, #507; `lib/individual-questions.ts`. Celowo nie trafiają do testu kandydata i nie mają punktów. Włączenie ich do testu kandydata nie jest w kryteriach R1 — nie proponuję |
| Tryb automatyczny: zadanie zwolnione bez kliknięcia, dostęp tylko dla shortlisty | ZROBIONE (baza) | PR #291, #497, #510, #517, #545; `tests/exercise-ai-auto-access-database.test.mjs` (R1-AUTO-ACCESS, R1-AUTO-GEN-FIX) |
| Prawdziwa wysyłka linku do kandydata (e-mail) w trybie automatycznym | CZEKA NA WŁAŚCICIELA | Prawdziwe wysyłki wstrzymane (SC-010 cz. B, termin wskaże właściciel). Dziś rekruter przekazuje link sam |
| Reguła R1 (test tylko dla shortlisty) w bazie | ZROBIONE | PR #273 |
| Strona kandydata: wejście, szkic, wysłanie, kod jednorazowy | ZROBIONE (także Preview) | `docs/checks/r1-preview-walk-2026-11-26.md` — PASS |
| Ocena człowieka z cytatami, wynik u rekrutera | ZROBIONE | PR #273; `tests/competency-candidate-journey.test.mjs` |
| Wynik w raporcie kandydata | ZROBIONE (także Preview) | PR #496; krok 8b PASS w `docs/checks/r1-preview-walk-2026-11-26b.md` |
| Jeden test końcowy obu trybów: wysłanie → odpowiedź → ocena → raport | DO ZROBIENIA TERAZ | Są tylko testy kawałków. Brak jednej ścieżki w bazie (jak SC-016a dla AC) z atrapą AI dla trybu ręcznego i automatycznego, z pakietem WERYFIKACJA. Zadanie nr 1 niżej |
| Test tylko z pakietem WERYFIKACJA lub AC | ZROBIONE | Decyzja 27.11.2026; PR #639, migracja `20261127170000_r7_competency_test_package_gate.sql`, `tests/competency-package-gate-database.test.mjs`; komunikat po polsku `lib/competency-package.ts` |

## 2. WERYFIKACJA — rozszerzony raport (R2 / SC-015)

Gotowe, gdy (ROADMAP): po R1 jedna pełna próbna rekrutacja i raport FREE i WERYFIKACJA (oceny,
cytaty, historyczne wersje, uprawnienia, wydruk) wskazany w raporcie statusu do akceptacji właściciela.

| Kryterium | Stan | Dowód / co dokładnie brakuje |
|---|---|---|
| Sekcje: wymagania z CV, test kompetencji, ćwiczenia, etapy i decyzja | ZROBIONE | PR #269, #498, #496, #501, #505; `lib/candidate-report*.ts` |
| Ekran i wydruk A4 | ZROBIONE | PR #483; Preview PASS (`docs/checks/r2-preview-walk-2026-11-26.md`) |
| Eksport CSV z rejestrem i historią (raport, firma, właściciel) | ZROBIONE | PR #476, #477, #482, #607; Preview PASS (`r2-preview-walk-2026-11-26.md`, `-26b.md`) |
| Uprawnienia (obca firma 404, rekruter vs właściciel) | ZROBIONE | jw., PASS |
| CSV zawiera też test, ćwiczenia i etapy | nie w kryteriach | Obserwacja O2: CSV ma tylko część z CV. Nie jest warunkiem R2 — nie proponuję bez decyzji |
| Stronicowanie 100+ eksportów, wpis byłego członka firmy | NOT RUN na Preview | `r2-preview-walk-2026-11-26b.md`; drobne, objęte testami bazy |
| Przykładowy raport FREE i WERYFIKACJA (zrzuty, PDF, CSV) w `docs/checks/` do pokazania właścicielowi | DO ZROBIENIA TERAZ | Na Preview są dane z 26.11. Brak zestawu „FREE (bez sekcji testu) vs WERYFIKACJA (z testem)”. Zadanie nr 3 niżej |
| Pełna próbna rekrutacja z prawdziwą analizą CV i zadaniem od AI | CZEKA NA WŁAŚCICIELA | Klucz dostawcy AI na Preview (nowy koszt) |
| Akceptacja raportu | CZEKA NA WŁAŚCICIELA | Akceptacja przykładowego raportu („Czeka na właściciela” w ROADMAP) |

## 3. ASSESSMENT CENTER (R3 / SC-016)

Gotowe, gdy (ROADMAP): jest zasada, kto może być asesorem; pełna sesja z dwoma asesorami na
fikcyjnych uczestnikach przechodzi od ćwiczeń do raportu; konto bez pakietu AC nie ma dostępu.
Etap 3: ścieżka R3 przechodzi **na Preview** dla konta firmy z pakietem.

| Kryterium | Stan | Dowód / co dokładnie brakuje |
|---|---|---|
| Zasada asesora (właściciel lub rekruter tej firmy, dwie różne osoby) | ZROBIONE | `docs/checks/sc016a-ac-end-to-end-2026-11-27.md`; migracje `20261106120000_…r13`, `20261112120000_…r16` |
| Sesja: 2 asesorów, 4 etapy, uzgodnienie, druga próba, notatka eksperta, raport bez rankingu, zamrożenie | ZROBIONE (baza) | PR #633, `tests/sc016a-ac-end-to-end-database.test.mjs` |
| Eksport CSV sesji, rejestr pobrań, jawne braki dowodów, równoczesna praca | ZROBIONE | PR #480, #486, #508, #512 |
| Bez pakietu AC brak dostępu: sesja | ZROBIONE | migracja `20261121090000_r3_ac_package_gate.sql`, `tests/ac-package-gate-database.test.mjs` |
| Bez pakietu AC brak dostępu: para asesorów poza sesją | ZROBIONE | PR #637, `20261127160000_r3_ac_pair_package_gate.sql`, `tests/ac-pair-package-gate-database.test.mjs`; komunikat po polsku PR #641 |
| Przejście całej sesji na Preview (konto z pakietem, dwa konta asesorów, raport, CSV; konto bez pakietu dostaje odmowę) | DO ZROBIENIA TERAZ | Nie ma pliku przejścia AC na Preview. Flaga `AC_PAIRED_SHEETS_PREVIEW=true` jest już ustawiona dla Preview `integration` (sprawdzone 18.12.2026, tylko nazwa i wartość flagi). Pakiet AC można nadać w bazie Preview tak, jak robi to aplikacja w trybie testowym. Zadanie nr 2 niżej |
| AC dla klientów na produkcji | poza R3 | Ekran AC działa tylko na Preview (`lib/assessment-center-preview.ts`). Udostępnienie klientom = decyzja o otwarciu sprzedaży AC (niżej, R7) |
| Migracje bram pakietu na produkcji | NIE SPRAWDZANO | Pliki są na `main`; czy są wgrane na produkcję — nie sprawdzałem. Wgranie tylko przez `db-migrate-production` po zgodzie właściciela |

## 4. Zakup i faktury WERYFIKACJI i AC (R7 / SC-019)

Gotowe, gdy (ROADMAP): na fikcyjnej firmie przechodzi zakup (tryb testowy Stripe) → zapłata →
otwarty właściwy pakiet i limity → wykorzystanie; bez zakupu dostępu nie ma.

| Kryterium | Stan | Dowód / co dokładnie brakuje |
|---|---|---|
| Zakup WERYFIKACJI (615 zł / 60 CV) i AC (1 499 zł / 50 CV) w trybie testowym, ceny z cennika | ZROBIONE (baza + HTTP, atrapa Stripe) | PR #556, #563, #578, #580–#583; `tests/sc019a-shop-e2e-database.test.mjs` (PR #635) |
| Zapłata otwiera właściwy pakiet i limit, powtórka zdarzenia nic nie dodaje, fałszywy podpis odrzucony | ZROBIONE | jw. |
| Bez zakupu brak dostępu: analiza CV, sesja AC, test kompetencji | ZROBIONE | jw. + PR #639 (luka 1 z SC-019a zamknięta) |
| Dopłata za CV ponad pulę (0,16 zł netto / CV, co 5) | ZROBIONE za flagą `PRICING_CV_SLIDER_ENABLED` | PR #581 |
| Zakup w trybie testowym na Preview przez prawdziwe konto testowe Stripe | CZEKA NA WŁAŚCICIELA | NOT RUN w SC-019a. W zmiennych Preview gałęzi `integration` nie ma klucza Stripe (sprawdzone 18.12.2026, tylko nazwy). Decyzja: czy dać testowe klucze Stripe (konto KTIG, bez kosztu) dla Preview |
| WERYFIKACJA i AC za prawdziwe pieniądze | brak kodu; otwarcie = CZEKA NA WŁAŚCICIELA | `lib/sc19-stripe-packages.ts` (`stripeLivePackageExtension`) i migracja `20261122090000` celowo pozwalają na żywo tylko PRESELEKCJĘ; WERYFIKACJA i AC pokazane jako „wkrótce”. Kod za wyłączoną flagą da się zbudować teraz (zadanie nr 4), ale włączenie sprzedaży i migracja na produkcji to decyzja właściciela |
| Faktura VAT z Fakturowni po opłaceniu WERYFIKACJI / AC | DO ZROBIENIA TERAZ (kod), uruchomienie CZEKA | `lib/sc19-stripe-invoices.ts`: faktura tylko dla PRESELEKCJI na żywo (`liveStripe`). W trybie testowym faktur nie ma z założenia. Część zadania nr 4 |
| Faktura korygująca po zwrocie (WERYFIKACJA / AC) | jak wyżej | Dla PRESELEKCJI zrobione (PR #591, #597) |
| Strona: „nie można jeszcze kupić” przy WERYFIKACJI i AC | ZROBIONE (R4, PR #489) | Zmiana napisu dopiero po otwarciu sprzedaży — decyzja właściciela |

## 5. Decyzje właściciela, które blokują resztę

| Sprawa | Co odblokowuje |
|---|---|
| Klucz dostawcy AI na Preview (nowy koszt) | R1 krok 3a, pełna próbna rekrutacja R2 |
| Testowe klucze Stripe dla Preview (bez kosztu, sekret) | przejście zakupu WERYFIKACJI i AC na Preview |
| Kiedy otworzyć sprzedaż WERYFIKACJI i AC za prawdziwe pieniądze (+ migracja na produkcji przez `production-approval`) | prawdziwy zakup i faktury WERYFIKACJI i AC |
| Termin prawdziwych wysyłek (SC-010 cz. B) | automatyczne wysłanie linku do testu e-mailem |
| Akceptacja przykładowego raportu | zamknięcie R2 |

## Kandydaci na następne zadania (PROPOSED)

| # | Zadanie | ROADMAP | LEVEL | SCOPE | Pliki | Testy |
|---|---|---|---|---|---|---|
| 1 | SC-014a — test końcowy testu kompetencji w obu trybach: firma z pakietem WERYFIKACJA, zadanie z atrapy AI; tryb ręczny (zatwierdzenie → dostęp dla shortlisty → odpowiedź → ocena z cytatem → sekcja w raporcie) i automatyczny (zwolnienie bez kliknięcia → to samo); osoba spoza shortlisty i firma bez pakietu nic nie dostają; dowód negatywny | R1 | L2 (tylko test, bez migracji) | BACKEND | nowy `tests/sc014a-competency-end-to-end-database.test.mjs`, dopisanie do istniejącej grupy w `package.json` (np. `test:exercise-ai-auto-access-db`), `docs/checks/sc014a-…md`, status w `docs/ROADMAP.md` | nowy test na PostgreSQL 16 z pełnym łańcuchem migracji (CI), `npm run typecheck` |
| 2 | SC-016d — przejście AC na Preview: fikcyjna firma z pakietem AC nadanym w trybie testowym w bazie Preview, dwa konta asesorów `example.com`, sesja z 2 finalistami → arkusze → uzgodnienie → raport → CSV; firma bez pakietu widzi polski komunikat odmowy; zrzuty | R3 | L1 | OPERATIONS | `docs/checks/r3-preview-walk-<data>.md`, `docs/checks/screens-r3-<data>/`, status w `docs/ROADMAP.md` | przejście ręczne na Preview (dane fikcyjne) |
| 3 | SC-015a — przykładowe raporty FREE (bez sekcji testu, odmowa testu) i WERYFIKACJA (z testem, ćwiczeniem, etapami) z Preview: PDF A4, CSV, zrzuty, do wskazania w raporcie statusu; bez nowej analizy AI (na istniejących danych testowych) | R2 | L1 | OPERATIONS | `docs/checks/r2-sample-reports-<data>.md`, `docs/checks/screens-r2-<data>/` | przejście ręczne na Preview |
| 4 | SC-019c — kod sprzedaży WERYFIKACJI i AC na żywo za wyłączoną flagą + faktura VAT i korekta z Fakturowni dla tych pakietów; domyślnie wyłączone, otwarcie i migracja na produkcji tylko po decyzji właściciela; trafia na produkcję wyłącznie przez promocję (rdzeń `PAYMENTS`) | R7 | L3 (płatności, migracja) | FULLSTACK | `lib/sc19-stripe-packages.ts`, `lib/sc19-stripe-invoices.ts`, `lib/sc19-stripe-runtime.ts`, nowa migracja `supabase/migrations/…_r7_stripe_live_packages.sql`, `supabase/preview-migrations.txt` | `npm run test:stripe`, `tests/sc19-stripe-database.test.mjs`, `tests/sc19-fakturownia-provider.test.mjs` (atrapy Stripe i Fakturowni), `npm run typecheck`, `npm run build` |
