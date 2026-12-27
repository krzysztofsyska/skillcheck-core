# R0/R1/R3 — dokończenie przejścia shortlisty na Preview (25.12.2026)

Zadanie SC-008b, issue #703. Dotyczy tylko punktów FAIL i NOT RUN z
`docs/checks/r3-r1-preview-shortlist-walk-2026-12-21.md` (PR #709), po poprawkach #712 i #719.

Tylko dane fikcyjne, tylko Preview. Nikomu nic nie wysłano, produkcji nie dotykano, ustawień Vercel nie
zmieniano, dostawcy AI nie wywoływano. Kodu nie zmieniano.

**Wynik: wszystkie sprawdzone punkty PASS, znalezisko F1 z 21.12 jest naprawione. Jedno nowe znalezisko (N1).**

## Na czym

- Preview gałęzi `integration`: `dpl_3Zpz7oaFs9fKw46Bn3m6zHUhXXfd`, commit
  `fd07ad1ae4074a30d93d751f4636cf91d881cdf0`. Dostęp przez tymczasowy link tylko do tego wdrożenia Preview.
- Chromium (Playwright), 1100×900, każde konto w osobnej sesji z logowaniem przez `/login`. Kontrola
  przeglądarki Vercel, która zatrzymała przejście 21.12, tym razem się nie pojawiła.
- Konta `r3-ac-walk-owner`, `-asesor1` (rekruter), `-widz`; „Rekrutacja testowa SC-008b shortlista”, Ewa Shortlistowa.

## Wyniki

Usunięcie i ponowne dodanie wykonał rekruter przyciskiem na ekranie analizy. Numery jak w notatce z 21.12.

| # | Krok | Rola | Wynik | Co widać |
|---|---|---|---|---|
| 4b | Ekran testu po usunięciu | rekruter | PASS | „Tej osoby nie ma na shortliście. Nowy link do testu możesz wydać dopiero po dodaniu jej do shortlisty. Możesz odwołać wcześniej wydany dostęp.”, stan „Poza shortlistą · rewizja dostępu 1”, jest tylko „Odwołaj dostęp” (zrzut 01) |
| 4b | Ekran testu po usunięciu | widz | PASS | Lista zadań bez stanu dostępu i bez przycisków |
| 4c | Sesja AC w szkicu | właściciel | PASS | Przy osobie „Ta osoba nie jest już na shortliście…”, a przy „Otwórz sesję” ostrzeżenie „Poza shortlistą: Ewa Shortlistowa…” (zrzut 02) |
| 4c | Sesja AC w szkicu | rekruter | PASS | Ta sama informacja z radą „poproś właściciela firmy o usunięcie jej z sesji” |
| 4d | Sesja AC | widz | PASS | 404 „Strona nie istnieje albo nie masz do niej dostępu.” (szkic przed usunięciem; sesja otwarta z osobą usuniętą i po ponownym dodaniu) |
| 4d | Otwarcie sesji z usuniętą finalistką | właściciel | PASS | Otwiera się mimo ostrzeżenia (tak działa baza); potem „Dopóki nie wróci na shortlistę, w tej sesji nie da się zapisać dla niej niczego nowego.” (zrzut 03) |
| 4d | Otwarta sesja | rekruter | PASS | Ta sama informacja z odnośnikiem do shortlisty |
| 4d | Odmowa zapisu: przypisanie asesorów, pierwsza próba, notatka eksperta | właściciel | PASS | Za każdym razem „Nie zapisano, bo tej osoby nie ma teraz na shortliście. Dodaj ją do shortlisty w nowej karcie…”; wpisana treść zostaje. W bazie 0 zapisów w sesji |
| 5 | Ponowne dodanie | rekruter | PASS | Ostrzeżenia w sesji AC i na ekranie testu znikają |
| 5 | Ponowne dodanie | widz | PASS | „Ta osoba jest na shortliście.”, bez przycisków zmiany (jest tylko „Odśwież stan”) |

Pozostałe znaleziska z 21.12: F2 (ostrzeżenie przy usuwaniu wspomina o sesji AC), F4 (jedna nazwa „shortlista”)
i F5 (rekruter czyta „Finalistów dodaje właściciel firmy.”) — widziane na ekranie jako poprawione.
F3 — powód odmowy widać w trzech formularzach wyżej; samego oddania arkusza nie sprawdzano.

## Nowe znalezisko

- **N1. Raport nie mówi o wydanym teście.** Ekran zadań pokazuje „Termin minął · rewizja dostępu 1”, a raport tej
  samej osoby: „Kandydat nie ma jeszcze testu kompetencji w tej rekrutacji.” (zrzut 04). Raport czyta tylko
  rozpoczęte testy. Osobne zadanie: issue #942.

## Nie sprawdzano (NOT RUN)

- Oddanie arkusza przez asesora po usunięciu osoby (pary nie dało się przypisać) i F6 (osoba bez wydanego dostępu).
- Nieaktualna analiza i strona kandydata z linkiem do testu. Prawdziwa analiza AI (brak klucza na Preview).

## Dane testowe zostawione na Preview

Sesja AC tej rekrutacji jest teraz otwarta, bez zapisów i bez asesorów; Ewa jest na shortliście (nowy wpis).
Hasła trzech kont zastąpiono losowymi, których nikt nie zna.
