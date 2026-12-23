// ROADMAP R1 SC-014j (issue #760): dlaczego zadanie nie może być dodane ani zmienione.
// Ekrany zadań (lista, nowe, jedno zadanie) pokazują ten sam komunikat.
import type { Position, Recruitment } from './supabase/database.types';
import { closedProcessReason } from './screening-closed.ts';

export function exerciseLockedNotice({ canEdit, recruitment, position }: {
  canEdit: boolean; recruitment: Pick<Recruitment, 'status'>; position: Pick<Position, 'status'>;
}): string | null {
  if (!canEdit) return 'Masz dostęp tylko do odczytu.';
  // Zadanie nie dotyczy kandydata, więc przyjmujemy zgłoszenie „nowe” tylko po to, by sprawdzić rekrutację i stanowisko.
  const reason = closedProcessReason({ application: { status: 'new' }, recruitment, position });
  return reason ? `${reason} Nie można teraz dodać ani zmienić zadania.` : null;
}
