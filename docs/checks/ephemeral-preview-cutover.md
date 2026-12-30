# SC-OPS-EPHEMERAL-CI — kontrolowany pilotaż i warunki wyłączenia

Issue #1156. Zgoda właściciela z 30.12.2026 w docs/DECYZJE.md. Obecne środowisko i bramki pozostają aktywne; **nie wolno wstrzymywać Preview na podstawie samego ukończenia pilota.**

## Pilot A

Nowy workflow Ephemeral Preview pilot: osobny, 30 min limit, uruchamiany wyłącznie na PR do integration zmieniającym pliki pilota. Standardowy Checks bez zmian. GitHub-hosted runner, jawna konfiguracja wyłącznie loopback, Supabase CLI v3.8.0 (SHA256 release), świeży lokalny Postgres/Auth/PostgREST/Storage/mail catcher. Brak environment/secrets i realnych dostawców. Pełny łańcuch migracji; syntetyczne konto i firma tworzone od zera, bez kopii danych. Istniejące smoke:preview i e2e:step4, rzeczywisty zbudowany Next i Chromium. Nie osłabiamy istniejących asercji CSP, testów czy bramek. Jeśli bootstrap lub test nie przejdzie, nie zmieniamy środowiska współdzielonego. Do etapu B Edge Functions nie są w środowisku pilota A.

Pierwszy przebieg [52829215925](https://github.com/krzysztofsyska/skillcheck-core/actions/runs/52829215925) na SHA `7034ac925e935646c1e623bb32ba113d2fbd7133`: instalacja, testy guardów 3/3, typecheck, CLI, start lokalnego Supabase/migracje i syntetyczny fixture PASS. Playwright 1.57.0 nie obsługiwał Ubuntu 26.04, testy browser NOT RUN. Standardowy Checks odrzucił skrypt fixture w scripts/ jako generator plików (mimo że zapisuje wyłącznie $GITHUB_ENV). Przeniesiono pomocnik do tests/helpers, przypięto Ubuntu 24.04 i Playwright 1.66.1; wymagane świeże CI. Samo uruchomienie Storage nie dowodzi upload/download/odmowy między firmami: zostaje jawny test Storage API z izolacją.

## Macierz przejścia (stan na otwarcie pilota)

| Powierzchnia | Istniejący dowód | Wymagany dowód przed odłączeniem | Status |
|---|---|---|---|
| SQL i migracje | Checks, sc19-migrations, preview-db-migrate, ledger i seed | świeży lokalny Supabase, pełne migracje, cykl wielokrotny, izolacja, rollback i wykrycie dryfu; zachować kontrole listy/haszy obowiązujące dziś | NOT RUN |
| Logowanie, CV, raport CSV, Step 4 | scripts/preview-smoke.cjs, scripts/step4-browser-e2e.cjs | rzeczywisty Auth/REST/Storage i Chromium we workflow, każde niepowodzenie czerwone | NOT RUN |
| R0/R1 — analiza, shortlista, broker i strona kandydata | #613, #703, #947, sc-wer-001-preview-runtime.md | testy w przeglądarce z dwoma firmami i rolami, rzeczywisty broker lokalnego DB, rotacja, cofnięcie, brak pakietu; realne AI osobno, bez płatnych wywołań bez zgody | NOT RUN |
| R2/R3 — raporty i AC | #338, #659, #685, #692, #947 oraz testy HTTP/SQL | rzeczywista przeglądarka, dwóch asesorów, druga próba, notatka, odmowy, 10/11 finalistów, raport/CSV | NOT RUN |
| Screening worker / AI / R9 | preview-ai-smoke.yml, #648, #461, testy ledger/budżet | lokalny Edge runtime/worker/syntetyczne odpowiedzi i odrębny dowód realnego dostawcy (nie oznaczać atrapy jako realne AI) | NOT RUN |
| Retell / R6 | retell-readonly i dryrun, webhook config | podpisany syntetyczny webhook, odmowy, bez rzeczywistych połączeń; rzeczywista integracja zewnętrzna w razie potrzeby poza pilotem i za zgodą | NOT RUN |
| Stripe / R7 | sc019a-shop-e2e-database, test sandbox (27.11) | równoważny test checkout bez opłat / właściwy pakiet, podpis webhooka, odmowy, dowód sandbox oddzielny od stub | NOT RUN |
| White-label / R8 | white-label-two-brands-http + DB | rzeczywista przeglądarka i izolacja, lokalne hosty; osobno odnotować obowiązkowy rzeczywisty DNS/TLS | NOT RUN |
| Preview deploy i pipeline | .github/workflows/preview-db-migrate.yml, preview-ai-smoke.yml, Vercel integration (branch-scoped env), AGENTS.md | przełączyć zależne workflowy i tryb developerski; odłączyć wszystkie zależności wyłącznie testowe, nie łagodzić zabezpieczeń Vercel i nie zmieniać Produkcji; zaktualizować instrukcje i kolejkę | NOT RUN |

Ścieżki z NOT RUN lub z nieuzyskanym dowodem muszą pozostać otwarte. Dotyczy też PR #648 (pilot AI, inny zakres); nie zmienić jego brancha ani treści. Następne etapy dopiero po odczycie wyników workflow na aktualnym SHA i niezależnym review.

## Bramka cutover

Nowa ścieżka przechodzi wszystkie obowiązujące scenariusze bez zależności od projektu Preview. CI zielone, niezależny PASS dokładnie na sprawdzanym SHA, dowód kolejnych poprawnych uruchomień przez bieżącą pracę, brak oczekujących zadań, które wymagają współdzielonej bazy. Przegląd konfiguracji Vercel i GitHub przed zmianą: zastąpić/wyłączyć jedynie zależności testowe po udowodnionej równoważności, nie dotykać produkcji. Zachować udokumentowaną ścieżkę powrotu. Dopiero wtedy transfer i wstrzymanie, bez usuwania. Jeśli którekolwiek kryterium brak, Preview pozostaje ACTIVE.
