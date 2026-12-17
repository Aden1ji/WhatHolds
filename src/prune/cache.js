import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * A small file cache for subset results. A key covers everything that can change a
 * verdict (model, attempts, the exact file text, the exact tests), so editing a test or
 * a block never reuses a stale answer. Subsets with an errored model call are never stored.
 */
export function cacheKey(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export async function openCache(path, { enabled = true } = {}) {
  let data = {};
  if (enabled) {
    try {
      const parsed = JSON.parse(await readFile(path, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed;
    } catch {
      /* no cache yet, or unreadable: start empty */
    }
  }
  return {
    get(key) {
      return enabled ? (data[key] ?? null) : null;
    },
    async set(key, value) {
      if (!enabled) return;
      data[key] = value;
      await mkdir(dirname(path), { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(data));
      await rename(tmp, path);
    },
  };
}
