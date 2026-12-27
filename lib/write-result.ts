// Zapis, po którym nie wiadomo, czy baza go przyjęła (zerwane połączenie, 5xx), może być już w bazie. Dlatego
// „nie zapisano” wolno mówić tylko przy kodzie odmowy: klasy 22, 23, 42, 55, P0 i 57014 albo brak tabeli w schemacie API.
export function writeRejected(error: { code?: string | null } | null | undefined): boolean {
  const code = error?.code ?? '';
  return /^(22|23|42|55|P0)\w{3}$/.test(code) || code === '57014' || code === 'PGRST205' || code === 'PGRST204';
}
