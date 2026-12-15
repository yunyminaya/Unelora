// Spreadsheet apps run a cell that starts with one of these as a formula; a signed number stays a number.
const FORMULA = /^(?:[=@\t\r]|[+-](?![\d.,\s]*%?$))/;

export function csvCell(value: string): string {
  const safe = FORMULA.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll("\"", "\"\"")}"` : safe;
}
