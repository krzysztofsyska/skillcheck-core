# OpenAI na Preview i testy SC-005/006, SC-009, R1 krok 3a, R9 — instrukcja

TASK: R0 (SC-005 + SC-006, SC-009), R1 krok 3a, R9 krok 1 · LEVEL: L3 (sekret dostawcy AI) ·
SCOPE: OPERATIONS · stan na 05.12.2026

Ten plik niczego nie zmienia. Wszystkie te kroki stoją z jednego powodu: na Preview
(`skillcheck-preview`) nie ma klucza dostawcy AI. To nowy koszt i nowy sekret, więc decyzja
i wpisanie klucza należą do właściciela. Wszystko inne robi wykonawca.

Tylko Preview i dane fikcyjne. Produkcja: bez zmian.

## Stan dziś (sprawdzone 05.12.2026, tylko nazwy zmiennych, bez wartości)

| Miejsce | Jest | Brakuje |
|---|---|---|
| Vercel, `skillcheck-core`, Preview, gałąź `integration` | `SCREENING_AI_ENABLED`, `SCREENING_WORKER_URL` (worker na `skillcheck-preview`), `SCREENING_WORKER_DISPATCH_SECRET`, `EXERCISE_AI_ENABLED`, zmienne brokera testu kompetencji | `OPENAI_API_KEY`; `AI_GATEWAY_ENABLED` (potrzebne dopiero w R9 — także w sekretach funkcji workera) |
| Supabase `skillcheck-preview`, funkcja `screening-worker` | wdrożona, aktywna (wersja 5, z początku listopada) | sekretów funkcji nie da się odczytać z sesji agenta; `OPENAI_API_KEY` trzeba wpisać, pozostałe (`SCREENING_AI_ENABLED`, `SCREENING_WORKER_DISPATCH_SECRET`, `SUPABASE_DB_URL`) sprawdzi pierwszy przebieg |
| GitHub, środowisko `preview-db` (workflow `preview-ai-smoke.yml`) | — | `OPENAI_API_KEY` (opcjonalnie, tylko dla automatycznego testu dymnego) |

Kto używa klucza (z kodu):

- analiza CV: `supabase/functions/screening-worker/index.ts` czyta `OPENAI_API_KEY` z sekretów
  funkcji Supabase — **nie** z Vercela;
- zadania z AI (R1 krok 3a): `app/dashboard/[companyId]/recruitments/[recruitmentId]/exercise-generation-action.ts`
  czyta `OPENAI_API_KEY` z Vercela; bez niego ekran pokazuje „Konfiguracja modelu jest
  niedostępna.” (`docs/checks/r1-preview-walk-2026-11-26b.md`);
- R9: ścieżka przez bramkę AI (`lib/ai-gateway/`) działa tylko przy `AI_GATEWAY_ENABLED=true` —
  osobno w Vercelu (zadania z AI) i w środowisku funkcji `screening-worker` (analiza CV,
  `supabase/functions/screening-worker/index.ts`).

## Decyzja właściciela (TAK/NIE)

„Czy dodać klucz OpenAI tylko dla Preview, w osobnym projekcie OpenAI z miesięcznym limitem
kosztu, który sam ustawisz?” Rekomendacja: TAK — osobny projekt pozwala ograniczyć wydatki
i porównać koszt z naszym rejestrem w R9 (warunek: różnica poniżej 5%). Kwotę limitu wybiera
właściciel; tego pliku nie dotyczy żadna cena.

## Kroki właściciela (jedno posiedzenie, ok. 10 minut)

Wartości klucza nie wklejaj w czacie ani w komentarzach.

1. **Osobny projekt w OpenAI.** Otwórz https://platform.openai.com/settings/organization/projects
   → **Create project** → nazwa `skillcheck-preview` → **Create**.
2. **Limit kosztu.** W ustawieniach tego projektu otwórz zakładkę limitów (**Limits**) i ustaw
   miesięczny budżet → zapisz. Nazwy przycisków w OpenAI się zmieniają; jeśli limit tylko
   ostrzega, a nie blokuje, agent zapisze to w pierwszym raporcie z przebiegu.
3. **Klucz.** https://platform.openai.com/api-keys → u góry wybierz projekt `skillcheck-preview` →
   **Create new secret key** → nazwa `skillcheck-preview` → **Create secret key** → skopiuj
   (pokazuje się raz).
4. **Supabase (analiza CV).** Otwórz
   https://supabase.com/dashboard/project/orbyscrupgnupifzlqxp/functions/secrets → **Add new
   secret** → **Name:** `OPENAI_API_KEY`, **Value:** klucz → **Save**. To projekt testowy
   `skillcheck-preview`, nie produkcja.
5. **Vercel (zadania z AI).** Otwórz
   https://vercel.com/krzysztofs-projects-b7ce87b5/skillcheck-core/settings/environment-variables
   → **Add New** → **Key:** `OPENAI_API_KEY`, **Value:** klucz → **Environments:** zaznacz
   **tylko Preview** → w polu gałęzi wpisz `integration` → zaznacz **Sensitive** → **Save**.
   Nie zaznaczaj Production.
6. (Opcjonalnie) **GitHub, test dymny.**
   https://github.com/krzysztofsyska/skillcheck-core/settings/environments → `preview-db` →
   **Add environment secret** → **Name:** `OPENAI_API_KEY`, **Value:** klucz → **Add secret**.

Na tym rola właściciela się kończy, poza akceptacją przykładowego raportu (SC-009, krok 4 niżej),
którą agent wskaże w raporcie statusu.

## Kroki wykonawcy (bez właściciela)

Przed startem: sprawdzić tylko nazwy zmiennych Preview (bez wartości) i że gałąź `integration`
ma świeże, udane wdrożenie Preview (po dodaniu zmiennej potrzebne jest nowe wdrożenie Preview —
następny PR do `integration` albo ponowne wdrożenie tylko Preview). Wdrożyć `screening-worker`
na `skillcheck-preview` z bieżącego SHA `integration` (zapis dozwolony tylko dla projektu
testowego, `AGENTS.md` zasada 2), bo wersja na Preview jest sprzed zmian z listopada.

Każdy przebieg kończy się plikiem `docs/checks/<krok>-preview-walk-<data>.md` (SHA, adres Preview,
kroki, PASS / FAIL / NOT RUN, zrzuty w `docs/checks/screens-…/`), bez danych osobowych i bez
wartości sekretów.

| Krok | Test | Gotowe, gdy (z `docs/ROADMAP.md`) |
|---|---|---|
| 1. SC-005 + SC-006 | fikcyjna firma, trzy konta: zarządzający, rekruter, tylko odczyt; wgranie 3–5 fikcyjnych CV → analiza AI → wynik na ekranie; dla każdej roli: co widzi i czego nie może | każda ocena ma uzasadnienie z cytatem z CV; każda rola widzi i robi tylko to, co powinna |
| 2. Szybki test dymny (opcjonalny) | gałąź `preview-ai/<nazwa>` → `preview-ai-smoke.yml` (wymaga kroku 6 właściciela) | worker przetwarza oczekujące syntetyczne analizy |
| 3. R1 krok 3a | ekran „Zadania”: „Przygotuj zadanie z pomocą AI” → propozycja → zatwierdzenie przez rekrutera; potem tryb „automatycznie” na tej samej firmie | propozycja powstaje i jest zatwierdzana; w trybie automatycznym dostęp dostaje tylko kandydat z shortlisty (reguła R1) |
| 4. SC-009 | ta sama rekrutacja: ranking → shortlista → raport z preselekcji → pobranie CSV; wpis w rejestrze pobrań | test całej drogi przechodzi; przykładowy raport (zrzuty i plik) wskazany w raporcie statusu do akceptacji właściciela |
| 5. R9 krok 1 | dopiero po krokach 1–4; dwie fikcyjne firmy; `AI_GATEWAY_ENABLED=true` w **dwóch** miejscach, tylko na Preview: w Vercelu (gałąź `integration`, zadania z AI) **i** w sekretach funkcji `screening-worker` na `skillcheck-preview` (analiza CV czyta flagę ze środowiska funkcji; bez niej omija bramkę, rejestr kosztów i budżety); to zwykła flaga, nie sekret, zmiana ustawień projektu testowego, nie produkcji; przed pomiarem potwierdzić, że każda analiza CV ma wpis w rejestrze kosztów; koszt każdego zlecenia w rejestrze, limity budżetu 80% i 100%, rozdzielenie budżetów firm, wybór modelu | policzone koszty różnią się od zużycia projektu `skillcheck-preview` w OpenAI o mniej niż 5% (zużycie agent odczytuje z panelu OpenAI w przeglądarce, logując się kontem właściciela przez Google) |

Po każdym kroku: status i dowód w `docs/ROADMAP.md` w tym samym PR (R0 SC-005/006, SC-009,
R1, R9).

Granice: tylko fikcyjne CV i dane; żadnej wysyłki do prawdziwych kandydatów; bez zmian
w Production; analiza AI i tak wymaga ludzkiej oceny wyniku; tylko zredagowany tekst CV trafia do
modelu.

## Wyłączenie

Najtaniej: w OpenAI usunąć klucz projektu `skillcheck-preview` (https://platform.openai.com/api-keys
→ ikona kosza). Analiza na Preview zatrzyma się z błędem konfiguracji, produkcja bez zmian.
