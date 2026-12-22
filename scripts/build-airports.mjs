// Rebuilds web/src/airports.json from the catalogue of the Planar app:
//   node scripts/build-airports.mjs ../planar
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const app = resolve(process.argv[2] ?? '../planar');
const lookup = createRequire(join(app, 'packages/stats/package.json'))('@photostructure/tz-lookup');
const timeZoneAt = lookup.default ?? lookup;
const database = new DatabaseSync(join(app, 'apps/mobile/assets/data/airports.db'), { readOnly: true });
const zones = [];
const zoneIndex = (zone) => {
  if (!zones.includes(zone)) zones.push(zone);
  return zones.indexOf(zone);
};
const airports = database.prepare('SELECT ident, iata, icao, name, lat, lon, scheduled FROM airports WHERE iata IS NOT NULL OR scheduled = 1 ORDER BY ident').all()
  .map(({ ident, iata, icao, name, lat, lon, scheduled }) =>
    [ident, iata ?? '', icao === ident ? '' : icao ?? '', name, Number(lat.toFixed(4)), Number(lon.toFixed(4)), zoneIndex(timeZoneAt(lat, lon)), scheduled]);
const { value: source } = database.prepare("SELECT value FROM meta WHERE key = 'source'").get();
const output = join(import.meta.dirname, '../web/src/airports.json');
writeFileSync(output, `{"source":${JSON.stringify(source)},"zones":${JSON.stringify(zones)},"airports":[\n${airports.map((row) => JSON.stringify(row)).join(',\n')}\n]}\n`);
console.log(`${airports.length} airports, ${zones.length} time zones`);
