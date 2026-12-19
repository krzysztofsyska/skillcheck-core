// ROADMAP R3 SC-016o — strona „Niezależne arkusze asesorów” bez pakietu ASSESSMENT CENTER
// pokazuje komunikat zamiast formularza przypisania (statyczny test źródła; dane fikcyjne).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(
  new URL('../app/dashboard/[companyId]/recruitments/[recruitmentId]/paired-assessor-sheets.tsx', import.meta.url),
  'utf8',
);

// Gałąź „brak pary”: od `if (!pair.data) {` do końca bloku z formularzem przypisania.
const branchStart = source.indexOf('if (!pair.data) {');
const branchEnd = source.indexOf('const result = await client.rpc(\'ac_read_pair\'');
const branch = source.slice(branchStart, branchEnd);

test('gałąź bez pary sprawdza pakiet ASSESSMENT CENTER po kontroli dostępu', () => {
  assert.ok(branchStart >= 0 && branchEnd > branchStart, 'nie znaleziono gałęzi bez pary');
  const accessCheck = branch.indexOf("company.owner_id !== user.id || !processOpen");
  const packageRead = branch.indexOf('screen.state ?? await loadAcPackageState(client, company.id)');
  assert.ok(accessCheck >= 0 && packageRead > accessCheck, 'odczyt pakietu musi być po kontroli dostępu');
});

test('przy braku pakietu renderuje AC_PACKAGE_MISSING_TEXT ze role="status" przed formularzem', () => {
  const missingBranch = branch.indexOf("acState === 'missing'");
  const messageAt = branch.indexOf('<p role="status">{AC_PACKAGE_MISSING_TEXT}</p>');
  const formAt = branch.indexOf('<PairedAssessorAssignmentForm');
  assert.ok(missingBranch >= 0, 'brak warunku acState === \'missing\'');
  assert.ok(messageAt > missingBranch, 'komunikat musi być w gałęzi „missing”');
  assert.ok(formAt > messageAt, 'formularz musi być renderowany dopiero po komunikacie');
  assert.match(branch, /<section><h2>Niezależne arkusze asesorów<\/h2><p role="status">\{AC_PACKAGE_MISSING_TEXT\}<\/p><\/section>/);
});

test('dla stanu innego niż „missing” formularz nadal jest renderowany (baza pozostaje ostateczną bramką)', () => {
  const missingBranch = branch.indexOf("if (acState === 'missing')");
  const teamLoad = branch.indexOf('loadAcTeam(client, company.id)');
  const formAt = branch.indexOf('<PairedAssessorAssignmentForm');
  assert.ok(missingBranch >= 0 && teamLoad > missingBranch, 'po warunku „missing” ma działać dotychczasowa ścieżka');
  assert.ok(formAt > teamLoad, 'formularz przypisania zostaje w gałęzi dla pozostałych stanów');
  assert.match(branch, /assignAssessmentCenterPair\.bind\(null, route\)/);
});
