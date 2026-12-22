/** "AF 1234", "af1234", "U2 4567" → { carrier: 'AF', number: '1234' }; null if not a flight number. */
export function parseFlightNumber(input: string): { carrier: string; number: string } | null {
  const m = /^\s*([A-Z0-9]{2}[A-Z]?)\s*-?\s*(\d{1,4}[A-Z]?)\s*$/i.exec(input);
  if (!m) return null;
  const carrier = m[1]!.toUpperCase();
  // Two-character codes may contain a digit, but not two digits.
  if (/^\d\d/.test(carrier)) return null;
  return { carrier, number: m[2]!.toUpperCase().replace(/^0+(?=\d)/, '') };
}
