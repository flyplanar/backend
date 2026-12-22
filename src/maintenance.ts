import { chmodSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { backup } from 'node:sqlite';
import type { Database } from './database.ts';

const SNAPSHOT = /^planar-(\d{4}-\d{2}-\d{2})\.sqlite$/;

export function listSnapshots(dataDir: string): { name: string; bytes: number }[] {
  try {
    const directory = join(dataDir, 'snapshots');
    return readdirSync(directory).filter((name) => SNAPSHOT.test(name)).sort().reverse()
      .map((name) => ({ name, bytes: statSync(join(directory, name)).size }));
  } catch {
    return [];
  }
}

/** One consistent copy of the database per day, taken without stopping the server. */
export async function takeDailySnapshot(database: Database, dataDir: string, keep: number, now: number): Promise<boolean> {
  const directory = join(dataDir, 'snapshots');
  const name = `planar-${new Date(now).toISOString().slice(0, 10)}.sqlite`;
  let created = false;
  if (keep > 0 && !listSnapshots(dataDir).some((snapshot) => snapshot.name === name)) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const partial = join(directory, 'partial.tmp');
    rmSync(partial, { force: true });
    await backup(database.raw, partial);
    chmodSync(partial, 0o600);
    renameSync(partial, join(directory, name));
    created = true;
  }
  for (const old of listSnapshots(dataDir).slice(keep)) rmSync(join(directory, old.name), { force: true });
  return created;
}
