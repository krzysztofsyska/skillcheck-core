// Wspólny format daty i godziny na ekranach rekrutera (SC-014d, issue #717): polska data, godzina i dopisek strefy.
export function polishDateTime(value: string): string {
  return `${new Date(value).toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw', dateStyle: 'long', timeStyle: 'short' })} (czasu polskiego)`;
}
