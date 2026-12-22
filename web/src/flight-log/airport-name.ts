/** Finds an airport from the name written in an export, such as "Geneva Intl.". Wrong guesses are worse than none. */
export interface NamedAirport {
  name: string;
  /** Has scheduled flights. */
  scheduled: boolean;
}

const GENERIC = new Set(['airport', 'international']);

/** Words of a name without accents or punctuation: "Geneva Intl." gives geneva, international. */
export function airportNameWords(name: string): string[] {
  return name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((word) => (word === 'intl' ? 'international' : word));
}

/** The words that tell airports apart, for a first search in a catalogue. */
export function distinctiveAirportWords(name: string): string[] {
  return airportNameWords(name).filter((word) => !GENERIC.has(word));
}

/**
 * The only airport that a name can mean, or null when there is none or more than one: "London Airport"
 * must not become Gatwick. The full name wins, then the name without "International Airport", then a
 * longer name that has every word.
 */
export function matchAirportName<T extends NamedAirport>(name: string, candidates: readonly T[]): T | null {
  const words = distinctiveAirportWords(name);
  if (!words.length) return null;
  const full = airportNameWords(name).join(' ');
  const short = words.join(' ');
  const tests: ((airport: T) => boolean)[] = [
    (airport) => airportNameWords(airport.name).join(' ') === full,
    (airport) => distinctiveAirportWords(airport.name).join(' ') === short,
    (airport) => {
      const known = new Set(airportNameWords(airport.name));
      return words.every((word) => known.has(word));
    },
  ];
  for (const matches of tests) {
    const found = candidates.filter(matches);
    const served = found.filter((airport) => airport.scheduled);
    const best = served.length ? served : found;
    if (best.length) return best.length === 1 ? best[0]! : null;
  }
  return null;
}
