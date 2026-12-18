# SC-016e — czy klient, który zapłaci za WERYFIKACJĘ albo ASSESSMENT CENTER, może z nich skorzystać (18.12.2026)

ROADMAP: R3 „Powiązanie z kontami firm, uprawnieniami i kupionym pakietem” oraz R7 „Prawdziwe
płatności Stripe … SC-019c”. Issue #338, #274 (parasole), koordynacja w #367 (18.12.2026, 11:48).
Audyt offline: bez sieci, bez sekretów, bez bazy, tylko kod z `integration` (commit `42992c5`,
po scaleniu PR #664) i dane syntetyczne.

## Po ludzku

**Tak, jest luka — i dotyczy obu pakietów, nie tylko Assessment Center.**

- Po włączeniu przełącznika `SC19_LIVE_EXTENDED_PACKAGES_ENABLED` (dziś wyłączony) klient na
  skillcheck.pl może zapłacić prawdziwymi pieniędzmi za WERYFIKACJĘ (615 zł) albo ASSESSMENT
  CENTER (1 499 zł). Płatność, faktura i przyznanie pakietu w bazie działają.
- Ale ekrany, które odróżniają te pakiety od PRESELEKCJI, działają **tylko na wersji testowej
  (Preview)**, nigdy na produkcji — i żaden przełącznik ani zakupiony pakiet tego nie zmienia:
  - **ASSESSMENT CENTER**: strona sesji, arkusze dwóch asesorów, eksport — na produkcji „nie
    znaleziono” albo komunikat „niedostępne”.
  - **WERYFIKACJA** (i testy kompetencji w AC): rekruter nie wyda kandydatowi testu, kandydat nie
    otworzy strony testu (`/zadanie-kompetencyjne` zwraca „Zadanie niedostępne.”), raport nie pokaże
    wyników testu.
- Klient dostałby więc tylko pulę analiz CV (60 albo 50), a w opisie zakupu ma obiecane „testy
  kompetencji dla kandydatów z shortlisty” i „sesję Assessment Center”.
- **Dziś nikt nie jest poszkodowany**: przełącznik jest wyłączony, więc oba pakiety są „wkrótce” i
  nie da się ich kupić za prawdziwe pieniądze.
- **Wniosek**: przełącznika sprzedaży na żywo nie włączać, dopóki nie zostanie wdrożona poprawka
  SC-016f (propozycja niżej, osobne zadanie). Poprawka nie wymaga zmiany cen ani pakietów.

Przy okazji dwie drobniejsze niespójności (nie blokują, ale trzeba je poprawić razem z
uruchomieniem): strona główna nadal pisze „nie można jeszcze kupić” niezależnie od przełącznika, a
jednorazowa konfiguracja Stripe w trybie na żywo nadaje obu produktom opis „wkrótce, nie można
jeszcze kupić” — ten opis może pojawić się na stronie płatności Stripe.

## Dowód

Test charakteryzujący `tests/sc016e-live-package-gates.test.mjs` (w grupie `npm run test:stripe`,
uruchamianej w CI). Zapisuje obecne zachowanie, niczego nie zmienia. Wynik lokalny 18.12.2026:
**7/7 PASS** (cała grupa `test:stripe`: 78/78 PASS).

Najważniejszy krok dowodu: sprzedaż na żywo wymaga wdrożenia produkcyjnego
(`sc19StripeGate` → `deployment: 'production'` tylko przy `VERCEL_ENV=production`;
`stripeLiveApproved` tylko dla `deployment === 'production'`; klucz live na Preview jest odrzucany),
a każdy ekran AC i testu kompetencji wymaga `VERCEL_ENV=preview` albo `NODE_ENV=development`. Test
sprawdza wszystkie 32 kombinacje pięciu przełączników na syntetycznej produkcji: w żadnej ekran AC
ani test kompetencji nie jest dostępny, a przy włączonej fladze pakiety są w sprzedaży.

## Mapa zależności (technicznie)

Oznaczenia: „prod OFF” = produkcja, `SC19_LIVE_EXTENDED_PACKAGES_ENABLED` wyłączona; „prod ON” = włączona.

### Sprzedaż i przyznanie pakietu

| Bramka | Plik:linia | Warunek | prod OFF | prod ON |
|---|---|---|---|---|
| Konfiguracja Stripe | `lib/sc19-stripe-config.ts:47-80` | `VERCEL=1`; Preview: tylko klucz test; produkcja: `main`, projekt produkcyjny, `https://skillcheck.pl`, rola `sc19_p24_checkout` | live możliwy | live możliwy |
| Zgoda na live | `lib/sc19-stripe-invoices.ts` (`stripeLiveApproved`), `lib/sc19-stripe-runtime.ts:104` | `mode=live` i `deployment=production` i działająca Fakturownia | jak obok | jak obok |
| Włącznik sprzedaży | `lib/sc19-stripe-runtime.ts:105` | `SC19_PACKAGES_ENABLED === 'true'` | wymagany | wymagany |
| Pakiety rozszerzone na żywo | `lib/sc19-stripe-packages.ts:201-209`, `lib/sc19-stripe-runtime.ts:101` | `SC19_LIVE_EXTENDED_PACKAGES_ENABLED === 'true'` | WERYFIKACJA i AC „wkrótce”, brak oferty | obie oferty w sprzedaży |
| Polityki bazy dla zamówień live | `supabase/migrations/20261218090000_r7_live_extended_packages.sql` | migracja (na produkcji tylko po zgodzie właściciela) | — | bez migracji zamówienie odrzucone (nic nie pobrano) |
| Przyznanie pakietu | tamże, `sc19_stripe.grant_package` (l. 59-82) | opłacone zamówienie test/live | — | analizy CV + `sc19_commerce.entitlements('package:<KOD>')` |
| Tekst oferty (co obiecujemy) | `lib/sc19-stripe-packages.ts:50-55` | stały | — | WERYFIKACJA: „60 analiz CV, testy kompetencji dla kandydatów z shortlisty i rozszerzony raport”; AC: „50 analiz CV, testy kompetencji, zadania praktyczne i sesja Assessment Center dla finalistów (5–6 osób)” |

### ASSESSMENT CENTER (R3)

| Bramka | Plik:linia | Warunek | Produkcja (flagi dowolne, z pakietem lub bez) | Preview z `AC_PAIRED_SHEETS_PREVIEW=true` |
|---|---|---|---|---|
| Pomocnik środowiska | `lib/assessment-center-preview.ts:1-4` | `AC_PAIRED_SHEETS_PREVIEW==='true'` i (`VERCEL_ENV==='preview'` lub `NODE_ENV==='development'`) | **false** | true |
| Link „Sesja Assessment Center” | `app/dashboard/[companyId]/recruitments/[recruitmentId]/page.tsx:31` | `canEdit && assessmentCenterPreviewEnabled()` | ukryty | widoczny |
| Strona sesji | `…/assessment-center/page.tsx:28` | jak wyżej, przed sprawdzeniem pakietu (l. 47, 77) | 404 | działa; bez pakietu komunikat |
| Akcje sesji | `…/assessment-center/actions.ts:43` | jak wyżej | „Sesje Assessment Center są niedostępne.” | działa |
| Eksport sesji | `…/assessment-center/export/route.ts:14` | `enabled: assessmentCenterPreviewEnabled()` | odmowa | działa |
| Arkusze pary asesorów | `…/paired-assessor-sheets.tsx:13`, `…/paired-assessor-actions.ts:15,29` | jak wyżej | brak / „Arkusze są niedostępne.” | działa |
| Brama pakietu w bazie | `supabase/migrations/20261121090000_r3_ac_package_gate.sql:53-60, 77, 99` | `package:ASSESSMENT_CENTER`, `available>0` (utworzenie sesji, otwarcie szkicu; SC-016b: para asesorów) | działa, ale nieosiągalna z interfejsu | działa |
| Odczyt pakietu na stronie | `lib/assessment-center-package.ts:15-24` | ten sam wiersz | — | komunikat o braku pakietu |

### WERYFIKACJA — test kompetencji (R1; dostępny też w pakiecie AC)

| Bramka | Plik:linia | Warunek | Produkcja (flagi dowolne, z pakietem lub bez) | Preview z flagami |
|---|---|---|---|---|
| Wydanie testu przez rekrutera | `…/competency-actions.ts:9-14` | `COMPETENCY_CANDIDATE_PREVIEW==='true'` i Preview/dev | „Brak uprawnień do zarządzania testem.” | działa |
| Widok rekrutera (wyniki, dostęp) | `…/applications/[applicationId]/exercises/page.tsx:15-16` | jak wyżej (+ `canEdit`) | brak sekcji, `?attempt=` → 404 | działa |
| Automatyczne wydanie dla shortlisty | `lib/exercise-ai-auto-access.ts:17-20`, `…/exercise-ai-auto-release-section.tsx:18` | `EXERCISE_AI_ENABLED` i `COMPETENCY_CANDIDATE_PREVIEW` i Preview/dev | nie wydaje | działa |
| Strona testu kandydata | `app/zadanie-kompetencyjne/route.ts:10-13` | Preview/dev i `COMPETENCY_CANDIDATE_PREVIEW` i `COMPETENCY_BROKER_ENABLED` | 404 „Zadanie niedostępne.” | 200 |
| Broker podejść (API) | `lib/competency-attempt-broker-runtime.ts:192-197` | tylko `COMPETENCY_BROKER_ENABLED==='true'` (bez warunku środowiska) | wyłączony domyślnie; nawet włączony nie ma strony, z której kandydat by go użył | działa |
| Sekcja testu w raporcie kandydata | `lib/candidate-report-competency.ts:98-101` | `COMPETENCY_CANDIDATE_PREVIEW` i Preview/dev | ukryta | widoczna |
| Brama pakietu w bazie | `supabase/migrations/20261127170000_r7_competency_test_package_gate.sql:83-91` | `package:WERYFIKACJA` lub `package:ASSESSMENT_CENTER`, `available>0` (nowy dostęp) | działa, ale nieosiągalna z interfejsu | działa |

Bez bramki środowiska (działa na produkcji niezależnie od pakietu): definicje zadań i obserwacje
rekrutera (`…/exercise-actions.ts`, `…/exercise-observation-actions.ts`), propozycje AI za
`EXERCISE_AI_ENABLED`. Czy baza wymaga pakietu dla tych funkcji — nie sprawdzano w tym audycie.

### Teksty dla kupującego

| Miejsce | Plik:linia | Co mówi | Zależy od flagi live? |
|---|---|---|---|
| Strona główna / cennik, porównanie pakietów | `app/components/marketing/package-comparison.tsx:66,71` | „w przygotowaniu … Nie można ich jeszcze kupić” | **nie** |
| Ekran zakupu w panelu | `app/dashboard/[companyId]/billing/checkout/checkout.tsx:32,284` | pakiet bez oferty = „wkrótce” | tak (przez listę ofert) |
| Konfiguracja Stripe (jednorazowa) | `lib/billing-stripe-ops.ts:75-77, 166` | w trybie live produkt WERYFIKACJA/AC z opisem „wkrótce, nie można jeszcze kupić.” | **nie**; płatność używa tej ceny przez klucz `skillcheck-core:<KOD>` (`lib/sc19-stripe-provider.ts:227-235`), więc opis produktu może być widoczny na stronie Stripe (prawdopodobne, nie sprawdzone na żywo) |

## Ustalenia

1. **ASSESSMENT CENTER — luka potwierdzona.** Na produkcji żaden ekran ani akcja sesji AC nie jest
   dostępna (warunek `VERCEL_ENV==='preview' || NODE_ENV==='development'`), niezależnie od flag i od
   pakietu. Po włączeniu sprzedaży na żywo klient zapłaci 1 499 zł i dostanie tylko 50 analiz CV.
   Zgodne z audytem `docs/checks/r3-preview-walk-2026-12-18.md` (PR #652/#659), który przeszedł sesję
   tylko na Preview.
2. **WERYFIKACJA — luka potwierdzona (nowe względem komentarza w #367).** Test kompetencji —
   główna różnica WERYFIKACJI względem PRESELEKCJI — na produkcji nie da się wydać, otworzyć ani
   zobaczyć w raporcie. Klient zapłaci 615 zł za 60 analiz CV, czyli więcej niż za PRESELEKCJĘ
   (300 zł / 60 CV), bez dodatkowej funkcji.
3. **Baza danych jest spójna.** Opłacone zamówienie live dodaje `package:<KOD>`, a bramy w bazie
   czytają dokładnie ten wiersz. Problem jest wyłącznie w warstwie aplikacji (bramki środowiska).
4. **Dziś brak szkody.** Flaga jest domyślnie wyłączona, a jej włączenie to decyzja właściciela.
5. **Teksty** strony głównej i konfiguracji Stripe nie śledzą flagi (patrz tabela wyżej).

## Propozycja poprawki (TYLKO PROPOZYCJA — nie wdrożona; zadanie SC-016f)

Zasada: ekrany płatnego pakietu na produkcji tylko wtedy, gdy **jednocześnie** (a) sprzedaż na
żywo pakietów rozszerzonych jest włączona (`SC19_LIVE_EXTENDED_PACKAGES_ENABLED==='true'`) i
(b) firma ma opłacony pakiet (`package:ASSESSMENT_CENTER` dla AC; `package:WERYFIKACJA` lub
`package:ASSESSMENT_CENTER` dla testu kompetencji). Domyślnie nic się nie zmienia.

1. Jeden pomocnik środowiska, np. `paidPackageScreensEnabled(env)`: Preview/dev jak dziś (z
   istniejącymi flagami) **albo** `VERCEL_ENV==='production'` i flaga live. Podmienić nim warunek w
   `lib/assessment-center-preview.ts`, `competency-actions.ts`, `exercises/page.tsx`,
   `lib/exercise-ai-auto-access.ts`, `lib/candidate-report-competency.ts`,
   `app/zadanie-kompetencyjne/route.ts` (strona kandydata potrzebuje też `COMPETENCY_BROKER_ENABLED`
   i działającego brokera na produkcji — osobna konfiguracja środowiska, decyzja właściciela).
2. Pakiet sprawdzać na produkcji przed pokazaniem ekranu (istniejące `loadAcPackageState`,
   `competencyPackageState`); ostateczna brama zostaje w bazie (PT402) — bez zmian w bazie i bez
   migracji.
3. Strona kandydata nie zna firmy przed wymianą tokenu — dla niej wystarczy warunek środowiska;
   pakiet sprawdza baza przy wydaniu dostępu.
4. Teksty: porównanie pakietów i opis produktu Stripe zależne od tej samej flagi.
5. Testy: odwrócić asercje „GAP” w `tests/sc016e-live-package-gates.test.mjs`; dodać przypadki
   produkcja + flaga + pakiet / bez pakietu / bez flagi.

Uwaga dla przeglądu: po wdrożeniu SC-016f ekrany AC i testu kompetencji (dziś „tylko Preview”)
stają się produkcyjne — to zmiana granicy bezpieczeństwa (L3), z testami HTTP i przeglądem.

## Nie sprawdzano (NOT RUN)

- Zachowanie na prawdziwym wdrożeniu produkcyjnym — NOT RUN (audyt offline, zakaz dostępu do
  produkcji poza odczytem; nie był potrzebny, warunki są w kodzie).
- Wygląd strony płatności Stripe z opisem „wkrótce” — NOT RUN (brak kluczy, offline).
- Brama pakietu dla definicji zadań i obserwacji — nie w zakresie.
