/**
 * Neutralne pytanie o wymaganie, gdy nie ma pytania, któremu można ufać. Osobny plik bez
 * importów, bo czyta go też pracownik analizy (Deno), a nie tylko aplikacja.
 * To samo zdanie, którego używa „Przygotowanie do rozmowy": rekruter nie dostaje dwóch pytań o to samo.
 */
export const fallbackGapQuestion =
  'Poproś o konkretny przykład z pracy, który pokazuje to wymaganie: sytuację, własne działania i rezultat.';
