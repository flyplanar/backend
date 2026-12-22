// The parts of the app's import-text.ts that flight logs need.
/** Shared limits and byte decoding for user-selected text imports. */
export const MAX_IMPORT_FILE_BYTES = 32 * 1024 * 1024;
/** Includes malformed/ignored rows and tags, before normalized valid points are known. */
export const MAX_IMPORTED_RAW_RECORDS = 300_000;
/** Prevents one adversarial delimiter-heavy line from becoming a huge cell array. */
export const MAX_IMPORTED_CELLS_PER_RECORD = 1_024;

export class ImportTextError extends Error {
  override name = 'ImportTextError';
}

function utf8SizeAtMost(text: string, maximum: number): boolean {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) bytes++;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else bytes += 3;
    } else bytes += 3;
    if (bytes > maximum) return false;
  }
  return true;
}

/** Guard direct parser calls as well as picker-based imports before allocating parsed rows. */
export function assertImportTextSize(text: string, maximum = MAX_IMPORT_FILE_BYTES): void {
  if (!utf8SizeAtMost(text, maximum)) {
    throw new ImportTextError(`file exceeds the ${Math.floor(maximum / (1024 * 1024))} MiB import limit`);
  }
}

export function assertImportByteSize(bytes: Uint8Array, maximum = MAX_IMPORT_FILE_BYTES): void {
  if (bytes.byteLength > maximum) {
    throw new ImportTextError(`file exceeds the ${Math.floor(maximum / (1024 * 1024))} MiB import limit`);
  }
}

/** Decode UTF-8, BOM-marked UTF-16, and common Windows CSV exports without losing accents. */
export function decodeImportBytes(bytes: Uint8Array): string {
  assertImportByteSize(bytes);

  let offset = 0;
  let encoding = 'utf-8';
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) offset = 3;
  else if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    encoding = 'utf-16le';
    offset = 2;
  } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    encoding = 'utf-16be';
    offset = 2;
  } else {
    const declaration = Array.from(bytes.subarray(0, 256), (byte) => (byte < 0x80 ? String.fromCharCode(byte) : ' ')).join('');
    const declared = /<\?xml\b[^?]*\bencoding\s*=\s*["']([a-z0-9._-]+)["']/i.exec(declaration)?.[1];
    if (declared) encoding = declared.toLowerCase();
  }

  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes.subarray(offset));
  } catch (error) {
    if (encoding !== 'utf-8') throw new ImportTextError(`unsupported or invalid text encoding: ${encoding}`);
    try {
      // CSV exporters commonly use the Windows 1252 code page without a BOM.
      return new TextDecoder('windows-1252', { fatal: true }).decode(bytes);
    } catch {
      throw new ImportTextError(error instanceof Error ? error.message : 'invalid text encoding');
    }
  }
}

const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:?\d{2})$/i;

/** Parses RFC 3339 timestamps only; offset-free times are rejected to avoid device-timezone drift. */
export function parseUtcTimestamp(value: string): number | null {
  const text = value.trim();
  const match = RFC3339.exec(text);
  if (!match) return null;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, , zone] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText ?? 0);
  const calendar = new Date(0);
  calendar.setUTCFullYear(year, month - 1, day);
  calendar.setUTCHours(hour, minute, second, 0);
  if (
    month < 1 || month > 12 || day < 1 || calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 ||
    calendar.getUTCDate() !== day || hour > 23 || minute > 59 || second > 59
  ) return null;

  if (!zone) return null;
  if (zone.toUpperCase() !== 'Z') {
    const digits = zone.slice(1).replace(':', '');
    if (Number(digits.slice(0, 2)) > 23 || Number(digits.slice(2)) > 59) return null;
  }
  const timestamp = Date.parse(text);
  return Number.isFinite(timestamp) ? timestamp : null;
}
