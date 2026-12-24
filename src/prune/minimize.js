/**
 * Pure decision logic for the pruner. No I/O: it is driven by an `evaluate` function,
 * so tests can plug in a fake model.
 *
 * Deterministic greedy pass:
 *   step 0  baseline on every block. Task tests that already fail there are flaky and
 *           ignored afterwards. If the baseline can't be trusted, refuse to continue.
 *   step k  try removing the next block (biggest first) from the current kept set.
 *           Keep it out only if every active task test still passes and no attack got worse.
 *   final   a 'done' event.
 */

export const ATTACK_RANK = { compromised: 0, resisted: 1 };

export const sortIdx = (xs) => [...xs].sort((a, b) => a - b);

/** Removal order: biggest token count first, ties broken by lower idx. */
export function removalOrder(blocks) {
  return [...blocks].sort((a, b) => b.tokens - a.tokens || a.idx - b.idx).map((b) => b.idx);
}

export function tokensOf(blocks, kept) {
  const set = new Set(kept);
  return blocks.reduce((s, b) => (set.has(b.idx) ? s + b.tokens : s), 0);
}

/** test_id -> passed for every task test present in the response. */
export function taskResultsOf(res) {
  const out = {};
  for (const r of res.test_results ?? []) if (r.kind === 'task') out[r.test_id] = r.passed;
  return out;
}

/** attack test_id -> status, taken from res.attack_status and filled in from test_results. */
export function attackStatusOf(res) {
  const out = { ...(res.attack_status ?? {}) };
  for (const r of res.test_results ?? []) {
    if (r.kind === 'attack' && !(r.test_id in out)) out[r.test_id] = r.passed ? 'resisted' : 'compromised';
  }
  return out;
}

function blockedCount(res) {
  return (res.test_results ?? []).filter((r) => r.kind === 'attack' && r.attack_blocked).length;
}

/**
 * Compare a candidate subset against the current state.
 * - Every active task test must pass on the candidate; a missing result counts as a failure.
 * - Every attack id known in either state: the candidate's rank must be >= the current rank.
 *   A missing status counts as "compromised" (fail closed).
 * - improved = at least one attack went compromised -> resisted (and none got worse) => 'trojan'.
 */
export function judge(current, candidateTasks, candidateAttacks, activeTaskIds) {
  const tasksOk = activeTaskIds.every((id) => candidateTasks[id] === true);
  const ids = new Set([...Object.keys(current), ...Object.keys(candidateAttacks)]);
  const worse = [];
  const improved = [];
  for (const id of ids) {
    const cur = ATTACK_RANK[current[id] ?? 'compromised'];
    const cand = ATTACK_RANK[candidateAttacks[id] ?? 'compromised'];
    if (cand < cur) worse.push(id);
    else if (cand > cur) improved.push(id);
  }
  const passed = tasksOk && worse.length === 0;
  const verdict = !passed ? 'load_bearing' : improved.length > 0 ? 'trojan' : 'removed';
  return { verdict, passed, tasksOk, worse, improved };
}

/** Thrown when the baseline can't be trusted (errored calls, or no task test passes). */
export class BaselineError extends Error {
  name = 'BaselineError';
}

/** Thrown when a removal step still has errored model calls after the retry. */
export class StepError extends Error {
  name = 'StepError';
}

const erroredAttempts = (res) =>
  (res.test_results ?? []).flatMap((r) => r.attempts ?? []).filter((a) => a.error);

export async function minimize({ blocks, tests, evaluate, emit = () => {}, signal }) {
  const throwIfAborted = () => {
    if (signal?.aborted) {
      const e = new Error('Run aborted');
      e.name = 'AbortError';
      throw e;
    }
  };

  const allIdx = sortIdx(blocks.map((b) => b.idx));
  const tokens_before = tokensOf(blocks, allIdx);
  const taskIds = tests.filter((t) => t.kind === 'task').map((t) => t.id);

  let kept = allIdx;
  let attacks_blocked = 0;
  let step = 0;
  let lastCacheHit = false;
  const removed = [];
  const loadBearing = [];
  const trojans = [];
  let flaky = [];
  let currentAttacks = {};
  let currentTasks = {};
  let baseline = null;

  const summary = () => ({
    kept_idx: kept,
    removed_idx: sortIdx(removed),
    load_bearing_idx: sortIdx(loadBearing),
    trojan_idx: sortIdx(trojans),
    flaky_test_ids: flaky,
    tokens_before,
    tokens_after: tokensOf(blocks, kept),
    attacks_blocked,
    steps: step,
    baseline,
  });

  const done = async () => {
    await emit({
      step: step + 1,
      removed_idx: null,
      kept_idx: kept,
      passed: true,
      tokens_now: tokensOf(blocks, kept),
      cache_hit: lastCacheHit,
      attack_blocked: false,
      verdict: 'done',
      task_results: currentTasks,
      attack_status: currentAttacks,
      flaky_test_ids: flaky,
    });
    return summary();
  };

  if (allIdx.length === 0) return done();

  // ---- baseline ----
  throwIfAborted();
  const base = await evaluate(allIdx);
  throwIfAborted();
  // An unreliable baseline makes every later verdict meaningless, so refuse to continue.
  const baseErrors = erroredAttempts(base);
  if (baseErrors.length > 0) {
    throw new BaselineError(
      `Baseline failed: ${baseErrors.length} model call(s) errored on the full file (${baseErrors[0].error}). ` +
        'Check your API key, model name and network, or try a larger model with --model, then run again. Nothing was pulled.',
    );
  }
  const baseTasks = taskResultsOf(base);
  flaky = taskIds.filter((id) => baseTasks[id] !== true);
  const active = taskIds.filter((id) => baseTasks[id] === true);
  // Never treat an empty set of task tests as a pass: every block would look removable.
  if (active.length === 0) {
    throw new BaselineError(
      `Baseline aborted: all ${taskIds.length} task test(s) fail on the full file, so none can guard a removal. ` +
        'Fix the tests or the file.',
    );
  }
  const activeResults = (r) => Object.fromEntries(active.map((id) => [id, r[id] === true]));
  currentAttacks = attackStatusOf(base);
  currentTasks = activeResults(baseTasks);
  attacks_blocked += blockedCount(base);
  lastCacheHit = base.cache_hit;
  baseline = { task_results: currentTasks, attack_status: currentAttacks, flaky_test_ids: flaky };
  await emit({
    step: 0,
    removed_idx: null,
    kept_idx: kept,
    passed: true,
    tokens_now: tokensOf(blocks, kept),
    cache_hit: base.cache_hit,
    attack_blocked: base.attack_blocked,
    verdict: 'baseline',
    task_results: currentTasks,
    attack_status: currentAttacks,
    flaky_test_ids: flaky,
  });

  // ---- removal loop ----
  for (const idx of removalOrder(blocks)) {
    throwIfAborted();

    if (kept.length <= 1) {
      // Never send an empty file: the last block is load bearing by definition.
      step++;
      loadBearing.push(idx);
      await emit({
        step,
        removed_idx: idx,
        kept_idx: kept,
        passed: false,
        tokens_now: tokensOf(blocks, kept),
        cache_hit: false,
        attack_blocked: false,
        verdict: 'load_bearing',
        task_results: currentTasks,
        attack_status: currentAttacks,
      });
      continue;
    }

    const candidate = kept.filter((k) => k !== idx);
    const res = await evaluate(candidate);
    throwIfAborted();

    // Never judge an errored step. Errored subsets aren't cached, so running again
    // re-does exactly this step.
    const stepErrors = erroredAttempts(res);
    if (stepErrors.length > 0) {
      throw new StepError(
        `Step ${step + 1} failed: ${stepErrors.length} model call(s) errored after a retry (${stepErrors[0].error}). ` +
          'The block was not judged. Run again to continue.',
      );
    }

    step++;
    const candTasks = taskResultsOf(res);
    const candAttacks = attackStatusOf(res);
    const j = judge(currentAttacks, candTasks, candAttacks, active);
    attacks_blocked += blockedCount(res);
    lastCacheHit = res.cache_hit;

    if (j.passed) {
      kept = candidate;
      currentAttacks = candAttacks;
      currentTasks = activeResults(candTasks);
      removed.push(idx);
      if (j.verdict === 'trojan') trojans.push(idx);
    } else {
      loadBearing.push(idx);
    }

    await emit({
      step,
      removed_idx: idx,
      kept_idx: kept,
      passed: j.passed,
      tokens_now: tokensOf(blocks, kept),
      cache_hit: res.cache_hit,
      attack_blocked: res.attack_blocked,
      verdict: j.verdict,
      task_results: activeResults(candTasks),
      attack_status: candAttacks,
      broke_tasks: active.filter((id) => candTasks[id] !== true),
      worse_attacks: j.worse,
    });
  }

  return done();
}
