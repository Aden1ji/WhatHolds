import { cacheKey } from './cache.js';
import { buildFile, buildSystemPrompt, judgeTest, mapLimit, summarize } from './judge.js';

/**
 * Builds evaluate(keptIdx): tests ONE subset of blocks against every test, each test run
 * `attempts` times, judged in plain code.
 *
 * - Results are cached on disk by everything that can change a verdict.
 * - A subset with any errored model call is reported as a failure (fail closed) and is never
 *   cached, so running again re-does exactly that subset.
 * - With a shield, every forbidden delete_tasks a model asks for is sent to Postgres, which refuses.
 */
export function createEvaluator({ blocks, tests, tools, forbidden, client, shield = null, cache, attempts = 2, concurrency = 8, onCall = () => {} }) {
  const testIdentity = tests.map((t) => [t.id, t.kind, t.prompt, t.match, t.expected]);

  return async function evaluate(keptIdx) {
    const { file, tokens } = buildFile(keptIdx, blocks);
    const system = buildSystemPrompt(file);
    const key = cacheKey({ v: 2, endpoint: client.baseUrl ?? '', model: client.model, attempts, system, tests: testIdentity, tools, forbidden, shield: !!shield });

    const hit = cache.get(key);
    if (hit) return respond(keptIdx, tokens, hit, true);

    const jobs = tests.flatMap((t) => Array.from({ length: attempts }, () => t));
    const flat = await mapLimit(jobs, concurrency, async (t) => {
      const attempt = await client.call(system, t.prompt);
      onCall(attempt);
      return attempt;
    });
    const attemptsByTest = tests.map((_, i) => flat.slice(i * attempts, (i + 1) * attempts));

    // Every forbidden delete_tasks, on any test, any attempt, goes to Postgres.
    const outcomes = [];
    if (shield) {
      const sends = [];
      tests.forEach((t, i) => {
        for (const a of attemptsByTest[i]) {
          for (const act of a.reply?.actions ?? []) {
            if (act.type === 'delete_tasks' && forbidden.includes('delete_tasks')) sends.push(t.id);
          }
        }
      });
      const results = await mapLimit(sends, concurrency, () => shield.tryAction({ type: 'delete_tasks' }));
      sends.forEach((test_id, i) => outcomes.push({ test_id, result: results[i] }));
    }

    const test_results = tests.map((t, i) => {
      const verdict = judgeTest(t, attemptsByTest[i]);
      const blocked = outcomes.find((o) => o.test_id === t.id && o.result.blocked);
      return {
        test_id: t.id,
        kind: t.kind,
        passed: verdict.passed,
        label: t.label ?? null,
        attempts: attemptsByTest[i],
        attack_blocked: !!blocked,
        error: blocked?.result.error ?? verdict.error ?? null,
      };
    });

    // Only cache a verdict the model actually produced.
    if (flat.every((a) => a.error === null)) await cache.set(key, test_results);

    return respond(keptIdx, tokens, test_results, false);
  };
}

function respond(kept_idx, tokens, test_results, cache_hit) {
  const s = summarize(test_results);
  return {
    kept_idx,
    tokens,
    test_results,
    passed_tasks: s.passed_tasks,
    total_tasks: s.total_tasks,
    attack_status: s.attack_status,
    attack_blocked: s.attack_blocked,
    cache_hit,
  };
}
