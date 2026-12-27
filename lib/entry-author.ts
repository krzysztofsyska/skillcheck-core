import {
  AC_ASSESSOR_UNKNOWN, acAssessorLabels, loadAcAssessorNames, loadAcTeam,
} from './assessment-center-session-export.ts';

/** Autor zapisu, gdy nie udało się odczytać zespołu firmy: neutralnie, bez identyfikatora konta. */
export const ENTRY_AUTHOR_UNKNOWN = 'nie udało się ustalić';

/**
 * SC-016v (issue #718): podpis autora w historii zadań i obserwacji. Te same nazwy co przy asesorach
 * (PR #500, #513): „Ty”, nazwa z bazy, a gdy rola jej nie widzi — „Właściciel firmy” / „Członek zespołu N”.
 * Gdy wszystkie zapisy są własne, niczego nie doczytuje.
 */
export async function loadEntryAuthorLabels(
  client: Parameters<typeof loadAcTeam>[0], companyId: string, recruitmentId: string,
  viewerId: string, ownerId: string, authorIds: ReadonlyArray<string>,
): Promise<(authorId: string) => string> {
  if (authorIds.every(id => id === viewerId)) return () => 'Ty';
  const [team, names] = await Promise.all([
    loadAcTeam(client, companyId), loadAcAssessorNames(client, companyId, recruitmentId),
  ]);
  const label = acAssessorLabels(viewerId, ownerId, team, names);
  return id => {
    const text = label(id);
    return text === AC_ASSESSOR_UNKNOWN ? ENTRY_AUTHOR_UNKNOWN : text;
  };
}
