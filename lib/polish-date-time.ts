// Wspólny format daty i godziny na ekranach rekrutera (SC-014d, issue #717): polska data, godzina i dopisek strefy.
// Wartość, której nie da się odczytać jako daty, nie psuje ekranu (SC-010g, issue #895).
export function polishDateTime(value: string): string {
  if (!Number.isFinite(Date.parse(value))) return 'nie udało się odczytać daty';
  return `${new Date(value).toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw', dateStyle: 'long', timeStyle: 'short' })} (czasu polskiego)`;
}
