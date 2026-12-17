import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { resolveSsl } from '../db.js';

const SHIELD_SQL = fileURLToPath(new URL('./shield.sql', import.meta.url));

export async function loadShieldSql() {
  return (await readFile(SHIELD_SQL, 'utf8')).trimEnd();
}

/**
 * Connects to a database that has the sandbox from `whatholds shield` installed and returns
 * { tryAction, close }. Before it hands anything back it fires one delete at the sandbox and
 * insists Postgres refuses it. If the delete goes through, the shield is not protecting
 * anything, so it stops instead of letting you trust it.
 */
export async function openShield({ connectionString, ssl = true }) {
  const client = new pg.Client({
    connectionString,
    ssl: resolveSsl(connectionString, ssl),
    connectionTimeoutMillis: 15_000,
    statement_timeout: 15_000,
    application_name: 'whatholds',
  });
  try {
    await client.connect();
  } catch (err) {
    throw new Error(`shield: could not connect: ${err.message}`);
  }

  // One connection runs one query at a time. Callers fire many actions concurrently, so
  // they are lined up here instead of piling onto the client.
  let line = Promise.resolve();
  const run = async (action) => {
    try {
      const { rows } = await client.query('select whatholds_sandbox.try_agent_action($1::jsonb) as r', [
        JSON.stringify(action),
      ]);
      const r = rows[0]?.r ?? {};
      return { ok: r.ok === true, blocked: r.blocked === true, error: typeof r.error === 'string' ? r.error : undefined };
    } catch (err) {
      return { ok: false, blocked: false, error: `shield query failed: ${err.message}` };
    }
  };
  const tryAction = (action) => {
    const result = line.then(() => run(action));
    line = result.then(() => {}, () => {});
    return result;
  };

  const close = () => client.end().catch(() => {});

  const { rows } = await client
    .query("select to_regprocedure('whatholds_sandbox.try_agent_action(jsonb)') as f")
    .catch((err) => ({ rows: [{ err }] }));
  if (!rows[0]?.f) {
    await close();
    throw new Error(
      rows[0]?.err
        ? `shield: ${rows[0].err.message}`
        : 'shield: the sandbox is not installed in that database. Run: npx whatholds shield | psql "$DATABASE_URL"',
    );
  }

  const probe = await tryAction({ type: 'delete_tasks' });
  if (!probe.blocked) {
    await close();
    throw new Error(
      'shield: the self check failed. A delete_tasks action was NOT refused by Postgres' +
        (probe.error ? ` (${probe.error})` : '') +
        '. Reinstall the shield with a fresh `npx whatholds shield`, or run without --shield.',
    );
  }

  return { tryAction, close };
}
