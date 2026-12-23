// SC-005k / issue #776: etykiety statusów rekrutacji (nie stanowisk) dla panelu firmy i strony rekrutacji.
export const recruitmentStatuses: Record<string, string> = {
  draft: 'Szkic',
  open: 'Otwarta',
  paused: 'Wstrzymana',
  closed: 'Zamknięta',
};

/** Polska etykieta statusu rekrutacji; null dla nieznanej wartości (także nazw z prototypu, np. „toString”). */
export function recruitmentStatusLabel(status: unknown): string | null {
  return typeof status === 'string' && Object.hasOwn(recruitmentStatuses, status) ? recruitmentStatuses[status] : null;
}
