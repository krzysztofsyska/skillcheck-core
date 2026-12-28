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

/**
 * SC-005az / issue #1088: na jaki status można zmienić rekrutację z obecnego. Szkic działa tak samo jak otwarta, a każda
 * zmiana statusu unieważnia gotowe analizy CV, więc szkicu nie „otwieramy”. Nieznany status: nic.
 */
export type RecruitmentTarget = 'open' | 'paused' | 'closed';
export function recruitmentTargets(status: unknown): RecruitmentTarget[] {
  switch (status) {
    case 'draft': case 'open': return ['paused', 'closed'];
    case 'paused': return ['open', 'closed'];
    case 'closed': return ['open'];
    default: return [];
  }
}
