import { geoBounds, geoContains } from 'd3-geo';
import type { Feature, Geometry } from 'geojson';
import { feature } from 'topojson-client';
import worldUrl from 'world-atlas/countries-50m.json?url';
import { distance, type LonLat } from './geo.ts';
import { language } from './i18n.ts';

export type Country = Feature<Geometry, { name: string }>;
let loading: Promise<{ shape: Country; bounds: [LonLat, LonLat] }[]> | null = null;

function load() {
  loading ??= fetch(worldUrl).then((r) => r.json()).then((topology) =>
    (feature(topology, topology.objects.countries) as unknown as { features: Country[] }).features.map((shape) => ({ shape, bounds: geoBounds(shape) as [LonLat, LonLat] })));
  loading.catch(() => { loading = null; });
  return loading;
}

const known = new Map<string, Country | null>();
const near = ([[west, south], [east, north]]: [LonLat, LonLat], [lon, lat]: LonLat, margin: number) =>
  lat >= south - margin && lat <= north + margin && (west <= east ? lon >= west - margin && lon <= east + margin : lon >= west - margin || lon <= east + margin);

/** Country of each airport, from its position. Everything is on this page: no service is asked. */
export async function findCountries(airports: Map<string, LonLat>): Promise<{ all: Country[]; of: Map<string, Country> }> {
  const world = await load();
  const of = new Map<string, Country>();
  for (const [code, point] of airports) {
    let country = known.get(code);
    if (country === undefined) {
      country = world.find(({ shape, bounds }) => near(bounds, point, 0) && geoContains(shape, point))?.shape ?? null;
      // Runways built on the sea, such as Kansai or Nice, fall just outside the coastline.
      let nearest = 60_000;
      if (!country) {
        for (const { shape, bounds } of world) {
          if (!near(bounds, point, 1)) continue;
          const visit = (value: unknown): void => {
            const list = value as unknown[];
            if (typeof list[0] === 'number') {
              const d = distance(list as LonLat, point);
              if (d < nearest) { nearest = d; country = shape; }
            } else list.forEach(visit);
          };
          visit((shape.geometry as { coordinates: unknown }).coordinates);
        }
      }
      known.set(code, country ?? null);
    }
    if (country) of.set(code, country);
  }
  return { all: world.map(({ shape }) => shape), of };
}

export function countryName(country: Country): string {
  const region = country.id === undefined ? undefined : new Intl.Locale(`und-${String(country.id).padStart(3, '0')}`).region;
  return (region && /^[A-Z]{2}$/.test(region) && new Intl.DisplayNames(language, { type: 'region' }).of(region)) || country.properties.name;
}
