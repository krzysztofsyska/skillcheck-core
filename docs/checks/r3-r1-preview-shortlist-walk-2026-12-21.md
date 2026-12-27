# R0/R1/R3 — shortlista z przycisku, test kompetencji i finalista AC na Preview (21.12.2026)

Zadanie SC-008b, issue #703, po PR #701 (przyciski „Dodaj do shortlisty” i „Usuń z shortlisty”).
Metoda jak w `docs/checks/r3-preview-walk-2026-12-18.md` i `docs/checks/r3-preview-o1-u3-2026-12-19.md`.

Tylko dane fikcyjne, tylko Preview. Nikomu nic nie wysłano, produkcji nie dotykano, ustawień Vercel nie
zmieniano, sekretów nie czytano, dostawcy AI nie wywoływano. Link do testu kompetencji nie jest zapisany
ani w tej notatce, ani na zrzutach.

**Wynik: przejście częściowe (BLOCKED w trakcie).** Dodanie, wydanie testu, dodanie finalistki, usunięcie i
ponowne dodanie działają w przeglądarce. Potem zabezpieczenie Vercel zaczęło pokazywać mojej przeglądarce
stronę „We're verifying your browser” (kod 403), więc nie obejrzałem ekranu testu ani otwartej sesji AC po
usunięciu osoby. Te punkty sprawdziłem tylko w bazie Preview i tak są oznaczone. Odpowiedź na pytanie z #701:
**ekrany AC w szkicu sesji nie mówią, że finalistka wypadła z shortlisty** (F1).

## Na czym

- Preview gałęzi `integration`: wdrożenie `dpl_CErfc6VKBV1SR71wNcYQe8vXk1qS`, commit
  `e670505c462c85d7c0be73248e40e2da3b1b9898` (PR #701), stan READY. Dostęp przez tymczasowy link tylko do
  tego wdrożenia (nie do produkcji, nie zapisany w repozytorium).
- Baza `skillcheck-preview` (`orbyscrupgnupifzlqxp`).
- Chromium (Playwright), okno 1100×900, każde konto w osobnej sesji z prawdziwym logowaniem przez `/login`.

## Dane testowe

Firma „Spacer R3 AC Sp. z o.o. (test)” z pakietem ASSESSMENT CENTER (SC-016d). Konta `example.com`:
`r3-ac-walk-owner` (właściciel), `r3-ac-walk-asesor1` (rekruter), `r3-ac-walk-widz` (widz).

Nowa rekrutacja „Rekrutacja testowa SC-008b shortlista” (dotychczasowe miały zamknięte sesje AC albo osoby już
na shortliście) z testem kompetencji „Plan rozmowy z pracownikiem (test SC-008b)” i trzema osobami: Ewa
Shortlistowa i Grażyna Nieaktualna (analiza zatwierdzona) oraz Filip Niezatwierdzony (analiza bez
zatwierdzenia). Na Preview nie ma klucza AI, więc analizy wpisano syntetycznie funkcjami pracownika analizy,
jak w SC-016d. **Wpisów shortlisty nie zakładano w bazie: wszystkie powstały z przycisku.**

## Wyniki

„Przeglądarka” = widziane na Preview. „Baza” = te same funkcje bazy, których używają ekrany, wywołane na
Preview jako dany użytkownik w transakcji, którą w całości wycofano.

| # | Krok | Rekruter | Widz | Co widać |
|---|---|---|---|---|
| 1 | Dodanie do shortlisty przyciskiem | PASS (przeglądarka) | PASS (przeglądarka) | Rekruter: „Tej osoby nie ma na shortliście.” → „Dodaj do shortlisty” → „Ta osoba jest na shortliście.”, także po odświeżeniu (zrzuty 01, 02). Widz: samo zdanie o stanie, 0 przycisków |
| 2 | Wydanie dostępu do testu kompetencji | PASS (przeglądarka) | PASS (przeglądarka) | Rekruter: „Wydaj dostęp do tej wersji” → jednorazowy podgląd linku (nie zapisano) → „Nie rozpoczęto · rewizja dostępu 1” (zrzut 03). Widz: nazwa zadania, bez stanu dostępu i bez przycisków |
| 3 | Dodanie do sesji AC jako finalistka | PASS (przeglądarka), wykonuje **właściciel** | PASS (przeglądarka, przed utworzeniem sesji) | Właściciel: sesja z szablonu HRBP, na liście wyboru tylko „Ewa Shortlistowa”, po dodaniu „Obecnie: 1.” Rekruter widzi sesję i finalistkę bez formularzy (planuje tylko właściciel; F5). Widz: 404 „Strona nie istnieje albo nie masz do niej dostępu.” |
| 4a | Usunięcie: ekran shortlisty | PASS (przeglądarka) | PASS (przeglądarka) | „Tej osoby nie ma na shortliście.” i ponownie „Dodaj do shortlisty” (ekran jak na zrzucie 01). Widz: samo zdanie. W bazie stary wpis zostaje z datą usunięcia |
| 4b | Usunięcie: ekran testu kompetencji | NOT RUN w przeglądarce; baza PASS | NOT RUN | Baza zwraca stan `unavailable`, który kod ekranu opisuje jako „Poza shortlistą” |
| 4c | Usunięcie: ekran AC, sesja w szkicu | FAIL (przeglądarka, właściciel i rekruter), F1 | NOT RUN | Finalistka nadal na liście, „Obecnie: 1.”, bez żadnej wzmianki o usunięciu |
| 4d | Usunięcie: AC, sesja otwarta | NOT RUN w przeglądarce; baza: blokady PASS | NOT RUN | Sesję da się otworzyć z usuniętą finalistką. Przypisanie asesorów, notatka, pierwsza próba i oddanie arkusza są odrzucane („Finalist must be shortlisted”). Finalistka zostaje w danych sesji i nie można jej już z niej usunąć (F1, F3) |
| 5 | Ponowne dodanie | PASS (przeglądarka) | NOT RUN | Nowy wpis na shortliście; test znów „Nie rozpoczęto · rewizja dostępu 1”, bez wydawania od nowa; finalistka dalej w sesji |
| 6 | Analiza niezatwierdzona | PASS (przeglądarka) | NOT RUN | „Nie można teraz dodać tej osoby do shortlisty. Najpierw sprawdź i zatwierdź analizę.”, bez przycisku (zrzut 04) |

Zrzuty: `docs/checks/r3-r1-preview-shortlist-walk-2026-12-21/` — `01-rekruter-przed-dodaniem.png`,
`02-rekruter-po-dodaniu.png`, `03-rekruter-test-wydany-bez-linku.png`, `04-analiza-niezatwierdzona.png`.
Zrzutu ekranu AC nie ma; dowodem dla 3 i 4c jest odczytany tekst strony.

## Znaleziska (nic nie poprawiano)

- **F1. Ekran AC nie mówi, że finalistka nie jest już na shortliście.** Po usunięciu nadal widać „Obecnie: 1.
  Twardy limit: 10. Finalistą może być tylko osoba z krótkiej listy tej rekrutacji.”, a niżej tę osobę, bez
  ostrzeżenia. Właściciel ma przycisk „Otwórz sesję” i według bazy otwarcie się uda. Potem każdy zapis dla tej
  osoby jest odrzucany, a usunąć jej z sesji już nie można („Usuń z sesji” działa tylko w szkicu). Wyjście:
  dodać ją z powrotem do shortlisty.
- **F2. Ostrzeżenie przy „Usuń z shortlisty” pomija AC.** Tekst: „Usunięcie nie kasuje zapisanych wyników ani
  historii wyboru. Dopóki osoba nie wróci na shortlistę, nie otworzy testu kompetencji ani nie dokończy już
  rozpoczętego, a czas testu biegnie dalej. Ponowne dodanie wymaga aktualnej, zatwierdzonej analizy.” Nie ma
  słowa o tym, że zapisy w sesji AC też się zatrzymają.
- **F3. Komunikat przy arkuszu nie podaje przyczyny** (z kodu, na ekranie nie widziany). Asesor oddający arkusz
  osoby usuniętej z shortlisty dostałby: „Nie potwierdzono zapisu. Sprawdź dostęp i stan rekrutacji; wpisana
  treść pozostaje w formularzu.”
- **F4. Dwie nazwy tego samego.** Ekran analizy i testu: „shortlista”; ekran AC: „krótka lista” („Dodaj
  finalistę z krótkiej listy”, „Na krótkiej liście nie ma kolejnych osób do dodania.”).
- **F5. Rekruter nie wie, kto dodaje finalistów.** Przed utworzeniem sesji widzi „Sesję planuje właściciel
  firmy.”, ale w gotowym szkicu nie ma już takiego zdania ani żadnego przycisku.
- **F6. Drobne.** Zanim wydano jakikolwiek dostęp, ekran testu osoby spoza shortlisty mówi: „Wydanie i rotacja
  linku wymagają aktywnej shortlisty. Możesz odwołać wcześniej wydany dostęp.”

## Co zatrzymało przejście

Podczas szybkiego przebiegu po usunięciu strony zaczęły zwracać 403 i „We're verifying your browser”. Po
przerwie jedna strona otworzyła się normalnie, ale przy następnym, celowo wolnym przebiegu kontrola wróciła na
początku. Przerwałem: nie zmieniałem przeglądarki tak, by udawała inną, ani ustawień ochrony. Przyczyny (tempo
czy sama automatyczna przeglądarka) nie ustaliłem.

## Nie sprawdzano (NOT RUN)

- W przeglądarce: ekran testu i raport kandydatki po usunięciu, otwarta sesja AC z usuniętą finalistką, treść
  odmów na ekranie, widz po ponownym dodaniu.
- Nieaktualna analiza („Wynik jest nieaktualny…”) — Grażyna jest na shortliście, ale jej CV nie zmieniono.
- Strona kandydata z linkiem do testu, przed usunięciem i po nim.
- Prawdziwa analiza AI (brak klucza na Preview). `npm run typecheck` i `npm run build` (brak zmian kodu).

## Dane testowe zostawione na Preview

Rekrutacja „Rekrutacja testowa SC-008b shortlista” z 3 osobami, 3 syntetycznymi analizami (2 zatwierdzone) i 1
testem kompetencji; 3 wpisy shortlisty (Ewa: usunięty i aktywny, Grażyna: aktywny); 1 dostęp do testu,
nierozpoczęty; sesja AC w szkicu z 4 etapami i Ewą jako finalistką. Nowe hasło kont `r3-ac-walk-owner`,
`-asesor1`, `-asesor2`, `-widz`, nigdzie niezapisane. Sprawdzenie w bazie (4b, 4d) niczego nie zostawiło.
