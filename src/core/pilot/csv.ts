/**
 * CSV writing, with the two things a hand-rolled CSV writer usually gets wrong.
 *
 * **Quoting.** A value containing a comma, a quote, or a newline has to be
 * quoted and its quotes doubled, or the row silently gains or loses columns
 * when it is read back.
 *
 * **Formula injection.** A spreadsheet treats a cell beginning `=`, `+`, `-`,
 * `@`, a tab, or a carriage return as a formula, and some will execute it — up
 * to and including issuing a shell command — the moment the file is opened.
 * The data here comes from a local file the user controls, so this is not the
 * classic untrusted-upload case; it is guarded anyway, because the export
 * exists precisely so the file can be sent to somebody else and opened on a
 * machine that trusts it.
 */

/** Characters that make a spreadsheet treat a cell as a formula. */
const FORMULA_LEADERS = ['=', '+', '-', '@', '\t', '\r'];

/**
 * Renders one value as a CSV field.
 *
 * `null` and `undefined` both become an empty field, which the data dictionary
 * defines as "not recorded or not asked". That is deliberately distinct from a
 * zero: a comfort rating of 0 and an unanswered question are different facts,
 * and collapsing them would quietly turn every skipped question into a good
 * outcome.
 */
export function csvField(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (typeof value === 'number') {
    // A non-finite number has no CSV representation that reads back as itself.
    return Number.isFinite(value) ? String(value) : '';
  }

  // Neutralised by a leading apostrophe, which every spreadsheet reads as
  // "this is text" and no parser mistakes for part of the value's meaning.
  const guarded = FORMULA_LEADERS.some((leader) => value.startsWith(leader)) ? `'${value}` : value;

  const needsQuotes = /[",\r\n]/.test(guarded);
  return needsQuotes ? `"${guarded.replaceAll('"', '""')}"` : guarded;
}

export function csvRow(values: (string | number | boolean | null | undefined)[]): string {
  return values.map(csvField).join(',');
}

/**
 * A complete CSV document.
 *
 * CRLF line endings and a trailing newline, because that is what RFC 4180 says
 * and what Excel on Windows — the overwhelmingly likely reader of a file
 * exported from a Windows desktop application — handles without complaint.
 */
export function csvDocument(
  header: string[],
  rows: (string | number | boolean | null | undefined)[][],
): string {
  return [csvRow(header), ...rows.map(csvRow)].join('\r\n') + '\r\n';
}
