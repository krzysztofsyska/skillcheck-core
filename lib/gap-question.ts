/**
 * Neutralne pytanie o wymaganie, gdy nie ma pytania, któremu można ufać. Osobny plik bez
 * importów, bo czyta go też pracownik analizy (Deno), a nie tylko aplikacja.
 * To samo zdanie, którego używa „Przygotowanie do rozmowy": rekruter nie dostaje dwóch pytań o to samo.
 * Uwaga: zmiana tekstu wpływa na wyniki już zapisane. Zdanie jest zapisywane razem z analizą, a `lib/exercise-ai.ts`
 * porównuje zapisane pytania z tą stałą (od tego zależy, czy dwa wiersze są duplikatem).
 */
export const fallbackGapQuestion =
  'Poproś o konkretny przykład z pracy, który pokazuje to wymaganie: sytuację, własne działania i rezultat.';
