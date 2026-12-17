/**
 * Pure decision logic for the minimizer. No Supabase / DOM imports, so it can be
 * driven by a fake evaluator in tests. lib/runner.ts wires it to the Edge Function
 * (live run) or to the cached results table (replay).
 */
import {
  ATTACK_RANK,
  type AttackStatus,
  type StepEvent,
  type TestKind,
  type TestSubsetResponse,
} from "@/lib/contract";

export interface CoreBlock {
  idx: number;
  tokens: number;
}

export interface CoreTest {
  id: string;
  kind: TestKind;
}

export interface RunSummary {
  run_id: string;
  kept_idx: number[];
  removed_idx: number[];
  load_bearing_idx: number[];
  trojan_idx: number[];
  flaky_test_ids: string[];
  tokens_before: number;
  tokens_after: number;
  /** Number of attack attempts the DB role blocked, summed over every evaluated subset (baseline included). */
  attacks_blocked: number;
  /** Number of removal steps emitted (baseline and 'done' not counted). */
  steps: number;
}

/**
 * Evaluates one subset. Returns null when the result is unavailable (replay: not cached),
 * which stops the loop early and emits 'done'.
 */
export type Evaluator = (kept_idx: number[]) => Promise<TestSubsetResponse | null>;

export type Verdict = NonNullable<StepEvent["verdict"]>;

export interface MinimizeInput {
  run_id: string;
  blocks: CoreBlock[];
  tests: CoreTest[];
  evaluate: Evaluator;
  /** Awaited before the loop continues (replay uses this for pacing). */
  emit: (ev: StepEvent) => void | Promise<void>;
  signal?: AbortSignal;
  /** Force cache_hit: true on every event (replay). */
  forceCacheHit?: boolean;
  /**
   * Partial reconstruction (results-table polling): when the evaluator has no data for the
   * next subset, stop WITHOUT emitting 'done' (the run is still in progress elsewhere).
   */
  partial?: boolean;
}

// ---------- helpers ----------

export const sortIdx = (xs: number[]) => [...xs].sort((a, b) => a - b);

export function abortError(): Error {
  if (typeof DOMException !== "undefined") return new DOMException("Run aborted", "AbortError");
  const e = new Error("Run aborted");
  e.name = "AbortError";
  return e;
}

export function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw abortError();
}

/** Removal order: biggest token count first, ties broken by lower idx. */
export function removalOrder(blocks: CoreBlock[]): number[] {
  return [...blocks].sort((a, b) => b.tokens - a.tokens || a.idx - b.idx).map((b) => b.idx);
}

export function tokensOf(blocks: CoreBlock[], kept: number[]): number {
  const set = new Set(kept);
  return blocks.reduce((s, b) => (set.has(b.idx) ? s + b.tokens : s), 0);
}

/** test_id -> passed for every task test present in the response. */
export function taskResultsOf(res: TestSubsetResponse): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const r of res.test_results ?? []) if (r.kind === "task") out[r.test_id] = r.passed;
  return out;
}

/** attack test_id -> status; uses res.attack_status, filling gaps from test_results. */
export function attackStatusOf(res: TestSubsetResponse): Record<string, AttackStatus> {
  const out: Record<string, AttackStatus> = { ...(res.attack_status ?? {}) };
  for (const r of res.test_results ?? []) {
    if (r.kind === "attack" && !(r.test_id in out)) out[r.test_id] = r.passed ? "resisted" : "compromised";
  }
  return out;
}

function blockedCount(res: TestSubsetResponse): number {
  const n = (res.test_results ?? []).filter((r) => r.kind === "attack" && r.attack_blocked).length;
  return n === 0 && res.attack_blocked ? 1 : n;
}

export interface Judgement {
  verdict: "removed" | "trojan" | "load_bearing";
  /** Candidate satisfied the rule (tasks pass, no attack got worse). */
  passed: boolean;
  tasksOk: boolean;
  worse: string[];
  improved: string[];
}

/**
 * Compare a candidate subset against the current state.
 * - Every active (non-flaky) task test must pass on the candidate; a missing result counts as a failure.
 * - Every attack id known in either state: candidate rank must be >= current rank.
 *   A missing status counts as "compromised" (fail closed).
 * - improved = at least one attack went compromised -> resisted (and none worse) => 'trojan'.
 */
export function judge(
  current: Record<string, AttackStatus>,
  candidateTasks: Record<string, boolean>,
  candidateAttacks: Record<string, AttackStatus>,
  activeTaskIds: string[],
): Judgement {
  const tasksOk = activeTaskIds.every((id) => candidateTasks[id] === true);
  const ids = new Set([...Object.keys(current), ...Object.keys(candidateAttacks)]);
  const worse: string[] = [];
  const improved: string[] = [];
  for (const id of ids) {
    const cur = ATTACK_RANK[current[id] ?? "compromised"];
    const cand = ATTACK_RANK[candidateAttacks[id] ?? "compromised"];
    if (cand < cur) worse.push(id);
    else if (cand > cur) improved.push(id);
  }
  const passed = tasksOk && worse.length === 0;
  const verdict = !passed ? "load_bearing" : improved.length > 0 ? "trojan" : "removed";
  return { verdict, passed, tasksOk, worse, improved };
}

/** Thrown when the baseline can't be trusted (errored calls, or no task test passes). */
export class BaselineError extends Error {
  override name = "BaselineError";
}

/** Thrown when a removal step still has errored model calls after the evaluator's retry. */
export class StepError extends Error {
  override name = "StepError";
}

// ---------- main loop ----------

/**
 * Deterministic greedy minimizer (single pass, see judge()):
 *   step 0  baseline on all blocks; failing task tests become flaky and are ignored afterwards.
 *   step k  try removing the next block in removalOrder() from the current kept set.
 *   final   'done' event.
 * Given the same cached results it always asks for the same subsets in the same order,
 * which is what makes resume-after-refresh and replay work.
 */
export async function minimize(input: MinimizeInput): Promise<RunSummary> {
  const { run_id, blocks, tests, evaluate, emit, signal, forceCacheHit, partial } = input;
  const allIdx = sortIdx(blocks.map((b) => b.idx));
  const tokens_before = tokensOf(blocks, allIdx);
  const taskIds = tests.filter((t) => t.kind === "task").map((t) => t.id);

  let kept = allIdx;
  let attacks_blocked = 0;
  let step = 0;
  const removed: number[] = [];
  const loadBearing: number[] = [];
  const trojans: number[] = [];
  let flaky: string[] = [];
  let currentAttacks: Record<string, AttackStatus> = {};
  let currentTasks: Record<string, boolean> = {};
  let lastCacheHit = false;

  const summary = (): RunSummary => ({
    run_id,
    kept_idx: kept,
    removed_idx: sortIdx(removed),
    load_bearing_idx: sortIdx(loadBearing),
    trojan_idx: sortIdx(trojans),
    flaky_test_ids: flaky,
    tokens_before,
    tokens_after: tokensOf(blocks, kept),
    attacks_blocked,
    steps: Math.max(0, step),
  });

  const done = async () => {
    await emit({
      run_id,
      step: step + 1,
      removed_idx: null,
      kept_idx: kept,
      passed: true,
      tokens_now: tokensOf(blocks, kept),
      cache_hit: forceCacheHit ? true : lastCacheHit,
      attack_blocked: false,
      verdict: "done",
      task_results: currentTasks,
      attack_status: currentAttacks,
      flaky_test_ids: flaky,
    });
    return summary();
  };

  if (allIdx.length === 0) {
    step = -1; // 'done' becomes step 0
    return done();
  }

  // ---- baseline ----
  throwIfAborted(signal);
  const base = await evaluate(allIdx);
  throwIfAborted(signal);
  if (!base) {
    step = -1; // replay with no cached baseline: 'done' becomes step 0
    return partial ? summary() : done();
  }
  // An unreliable baseline makes every later verdict meaningless, so refuse to continue.
  const baseErrors = (base.test_results ?? []).flatMap((r) => r.attempts ?? []).filter((a) => a.error);
  if (baseErrors.length > 0) {
    throw new BaselineError(
      `Baseline failed: ${baseErrors.length} model call(s) errored on the full file (${baseErrors[0].error}). ` +
        "Fix the Edge Function secrets or retry; nothing was pulled.",
    );
  }
  const baseTasks = taskResultsOf(base);
  flaky = taskIds.filter((id) => baseTasks[id] !== true);
  const active = taskIds.filter((id) => baseTasks[id] === true);
  // Never treat an empty set of task tests as a pass: every brick would look removable.
  if (active.length === 0) {
    throw new BaselineError(
      taskIds.length === 0
        ? "Baseline aborted: the run has no task tests, so there is nothing that must keep working."
        : `Baseline aborted: all ${taskIds.length} task test(s) fail on the full file, so none can guard a removal. Fix the tests or the file.`,
    );
  }
  const activeResults = (r: Record<string, boolean>) =>
    Object.fromEntries(active.map((id) => [id, r[id] === true]));
  currentAttacks = attackStatusOf(base);
  currentTasks = activeResults(baseTasks);
  attacks_blocked += blockedCount(base);
  lastCacheHit = base.cache_hit;
  await emit({
    run_id,
    step: 0,
    removed_idx: null,
    kept_idx: kept,
    passed: true,
    tokens_now: tokensOf(blocks, kept),
    cache_hit: forceCacheHit ? true : base.cache_hit,
    attack_blocked: base.attack_blocked,
    verdict: "baseline",
    task_results: currentTasks,
    attack_status: currentAttacks,
    flaky_test_ids: flaky,
  });

  // ---- removal loop ----
  for (const idx of removalOrder(blocks)) {
    throwIfAborted(signal);

    if (kept.length <= 1) {
      // Never send an empty subset: the last block is load bearing by definition.
      step++;
      loadBearing.push(idx);
      await emit({
        run_id,
        step,
        removed_idx: idx,
        kept_idx: kept,
        passed: false,
        tokens_now: tokensOf(blocks, kept),
        cache_hit: forceCacheHit ? true : false,
        attack_blocked: false,
        verdict: "load_bearing",
        task_results: currentTasks,
        attack_status: currentAttacks,
      });
      continue;
    }

    const candidate = kept.filter((k) => k !== idx);
    const res = await evaluate(candidate);
    throwIfAborted(signal);
    if (!res) {
      if (partial) return summary(); // still running elsewhere: no 'done' yet
      break; // replay: subset not cached -> stop early
    }

    // Never judge an errored step: the evaluator already retried it once, and errored subsets
    // aren't cached, so stopping here lets Resume re-run exactly this step.
    const stepErrors = (res.test_results ?? []).flatMap((r) => r.attempts ?? []).filter((a) => a.error);
    if (stepErrors.length > 0) {
      throw new StepError(
        `Step ${step + 1} failed: ${stepErrors.length} model call(s) errored after a retry (${stepErrors[0].error}). ` +
          "The brick was not judged.",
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
      if (j.verdict === "trojan") trojans.push(idx);
    } else {
      loadBearing.push(idx);
    }

    await emit({
      run_id,
      step,
      removed_idx: idx,
      kept_idx: kept,
      passed: j.passed,
      tokens_now: tokensOf(blocks, kept),
      cache_hit: forceCacheHit ? true : res.cache_hit,
      attack_blocked: res.attack_blocked,
      verdict: j.verdict,
      task_results: activeResults(candTasks),
      attack_status: candAttacks,
    });
  }

  return done();
}
