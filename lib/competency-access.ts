import type { CompetencyAccess } from './competency-staff.ts';

// Jedno źródło reguły: czy wydany dostęp do testu można jeszcze odwołać. Osobny plik, bo korzysta z niego
// też formularz w przeglądarce, który nie powinien wczytywać całej oceny testu z competency-staff.
export function competencyAccessRevocable(grant:Pick<CompetencyAccess,'state'>):boolean {
 return !['revoked','withdrawn','expired'].includes(grant.state);
}
