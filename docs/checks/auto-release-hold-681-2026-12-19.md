# Wstrzymanie automatycznego wydania #681 (`CHERRY_PICK_CONFLICT_OR_EMPTY`) — 19.12.2026

Zakres: tylko odczyt i opis. Nie uruchamiano wydania, nie zmieniano bramek, workflow ani polityki,
nie dotykano produkcji. Pozycja ROADMAP: „Utrzymanie wydań” (#369).

## Przyczyna

To **prawdziwy konflikt**, nie pusty cherry-pick. #681 zmienia tylko `docs/DECYZJE.md`,
`docs/ROADMAP.md` i `docs/cennik-2026-11-02.md`. Publikator kopiuje na `main` dokładnie jeden
łatany merge (`git cherry-pick -x -m 1 d9049e4`, `tools/release/auto/publisher.mjs`, `startRelease`),
a `main` nie ma jeszcze trzech wcześniejszych PR-ów z `integration`, które zmieniły te same
miejsca w tych samych plikach. Git zgłasza konflikt w `docs/DECYZJE.md` i `docs/ROADMAP.md`
(po jednym bloku w każdym).

Wcześniejsze PR-y z `integration`, których nie ma na `main` (`git log origin/main..origin/integration`):

| PR | Commit | Dlaczego nie poszedł automatem |
|---|---|---|
| #677 (R2, 1 wiersz ROADMAP) | `c1daca6` | `MERGE_SHAPE_UNSUPPORTED` — wchodził jako squash (jeden rodzic) |
| #678 (SC-016h, audyt + test + DECYZJE + ROADMAP + `package.json`) | `a8f6074` | `MERGE_SHAPE_UNSUPPORTED` — squash |
| #679 (SC-019e, audyt #590 + test Stripe + ROADMAP) | `b66435a` | `PAYMENTS_CONTENT:docs/ROADMAP.md`, `…/sc019e-…md`, `tests/sc19-stripe-live.test.mjs` |
| #681 (ten PR) | `d9049e4` | `CHERRY_PICK_CONFLICT_OR_EMPTY` |

Zależność, która wywołuje konflikt, to **#678**: #681 dopisuje sekcję `## 18.12.2026` w
`docs/DECYZJE.md` tuż pod wpisem z #678 i poprawia wiersze ROADMAP, które #678 już zmienił.

## Dowody

- `gh api repos/krzysztofsyska/skillcheck-core/issues/681/comments` (komentarz bota 19.12.2026 10:15:
  `sc-auto-release-held:v1`, `head_sha` `e0405a43…`, powód `CHERRY_PICK_CONFLICT_OR_EMPTY`).
- Log zadania `publish` z przebiegu 50475037532 (19.12.2026 10:14), sekcja `held`: #677 i #678
  `MERGE_SHAPE_UNSUPPORTED`, #679 `PAYMENTS_CONTENT:*`, #681 `CHERRY_PICK_CONFLICT_OR_EMPTY`.
  Reguła kształtu merge'a: `publisher.mjs`, `evaluate` (wymaga merge'a z dwoma rodzicami).
- Odtworzenie lokalne: `git checkout -B scratch origin/main && git cherry-pick -x -m1 d9049e4` →
  `CONFLICT (content)` w `docs/ROADMAP.md` i `docs/DECYZJE.md`; `docs/cennik-2026-11-02.md` bez konfliktu.
- Macierz: ten sam cherry-pick na `origin/main` plus wybrane wcześniejsze commity:

  | Dołożone przed #681 | Wynik #681 |
  |---|---|
  | nic | konflikt |
  | #677 | konflikt |
  | #679 | konflikt |
  | #677 + #679 | konflikt |
  | **#678** | **czysto** |
  | #677 + #678, #678 + #679, #677 + #678 + #679 | czysto |

  Wniosek: bez #678 na `main` #681 nie przejdzie, niezależnie od #677 i #679.
- `git diff --stat origin/main origin/integration`: 8 plików, +361/−5: trzy pliki docs z #681,
  `docs/checks/sc016h-…`, `docs/checks/sc019e-…`, `package.json` (jedna linia skryptu
  `test:assessments`), `tests/sc016h-exercise-package-gates.test.mjs`, `tests/sc19-stripe-live.test.mjs`.
  `git diff --name-only origin/main origin/integration -- supabase .github tools` — 0 plików.
  Na `main` nie ma commitów z treścią spoza `integration` (różnią się tylko commity scalające).
- Brak otwartych PR-ów do `main` i brak otwartego `[auto-release-freeze]` w chwili sprawdzenia.

## Dlaczego ponowna próba automatu nie pomoże

Komunikat bota („nowy commit w tym PR i nowe review odblokowują ponowną próbę”) nie rozwiązuje
tego przypadku: to nie jest sprawa SHA #681, tylko stanu `main`. Wcześniejszych blokad nie da się
zdjąć bez zmiany polityki: kształt merge'a #677 i #678 jest już zapisany w historii `integration`,
a #679 dotyka rdzenia płatności (`PAYMENTS_CONTENT`), który według `AGENTS.md` („Continuous
release policy”) idzie na produkcję tylko przez promocję. Obejście publikatora (zmiana polityki,
force-push, ręczny `release/auto-*`) jest poza zakresem i niedozwolone.

## Minimalna ścieżka zgodna z #369 i „Production loop”

Właściwa trasa to **promocja `integration -> main`** (AGENTS.md, „Production loop”), jedna dla
wszystkich czterech PR-ów (#677, #678, #679, #681), bo nie da się ich rozdzielić:

1. Builder przygotowuje PR promocji z manifestem wydania. Zawartość (stan z 19.12.2026, `main`
   `a824bf31`, `integration` `d9049e4f`): wyłącznie dokumenty, testy offline i jedna linia
   `package.json` (skrypt testów); **brak migracji**, brak zmian w `supabase/`, `.github/`, `tools/`,
   brak zmian kodu aplikacji. Do listy dojdą ewentualne PR-y, które wejdą do `integration` do tego czasu
   (w tym PR z tym dokumentem).
2. Wszystkie wymagane checki zielone na dokładnym SHA głowy PR-a promocji.
3. Niezależna sesja recenzenta (niebędąca autorem żadnej zmiany) wystawia PASS na ten SHA; każde
   zgłoszenie bota naprawione lub odpowiedziane. Brak migracji, więc pytanie o schemat sprzed migracji
   jest bez przedmiotu.
4. Ta sama sesja recenzenta scala promocję (metoda `merge`, `expectedHeadSha` = zrecenzowany SHA).
   Builder nie scala.
5. Brak migracji: nie jest potrzebna zgoda właściciela w `production-approval`. Po scaleniu sesja
   scalająca informuje właściciela po polsku, co weszło, a smoke testy i dokumentacja produkcji są
   wymagane przed DONE.

Nie ma tu nowej bramki ani kliknięcia właściciela. Decyzji nie podejmuję za właściciela: promocja
nie zmienia cen, zakresu ani kosztów, a #679 i #678 były już zrecenzowane (PASS) i scalone do
`integration`.

Od tego momentu następne PR-y wchodzące do `integration` jako merge z dwoma rodzicami i bez treści
płatności wracają na ścieżkę automatu, bo `main` będzie już zawierał ich poprzedników.

## Uwaga na przyszłość (bez zmian w tej sesji)

Dwa z czterech wstrzymań wynikają z metody scalania (squash zamiast merge z dwoma rodzicami:
`MERGE_SHAPE_UNSUPPORTED`). Reviewer scalający do `integration` powinien używać metody `merge`,
żeby publikator mógł przejąć PR. To wymaga tylko zmiany nawyku, nie polityki.
