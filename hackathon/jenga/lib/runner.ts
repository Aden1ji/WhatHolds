/**
 * Browser-side minimizer loop. Talks to Supabase (tables + the test_subset Edge Function)
 * and delegates every decision to lib/runner-core.ts.
 *
 * Event delivery (runMinimizer):
 *  - broadcast !== false (default): every StepEvent goes through publishStep() ONLY.
 *    publishStep notifies this tab's onStep() listeners synchronously and broadcasts on
 *    `run:${run_id}` to other tabs. If opts.onStep is given it is registered as an onStep()
 *    listener for the duration of the run, so it fires exactly once per event.
 *    => Do NOT pass a callback you have ALSO registered yourself with onStep(), or it fires twice.
 *  - broadcast === false: opts.onStep is called directly; nothing is published.
 * replay() never broadcasts; it only calls opts.onStep.
 */
import { FunctionsFetchError, FunctionsHttpError, FunctionsRelayError } from "@supabase/supabase-js";
import {
  TEST_SUBSET_FN,
  subsetHash,
  type AttackStatus,
  type MatchMode,
  type Result,
  type StepEvent,
  type TestKind,
  type TestResult,
  type TestSubsetRequest,
  type TestSubsetResponse,
} from "@/lib/contract";
import { ensureAnonSession, getSupabase } from "@/lib/supabase";
import { onStep, publishStep } from "@/lib/realtime";
import { splitMarkdown } from "@/lib/splitter";
import {
  abortError,
  minimize,
  sortIdx,
  throwIfAborted,
  type CoreBlock,
  type CoreTest,
  type Evaluator,
  type RunSummary,
} from "@/lib/runner-core";

export type { RunSummary } from "@/lib/runner-core";

export interface NewTest {
  kind: TestKind;
  content: string;
  match: MatchMode;
  expected: string | null;
  owasp_label: string | null;
}

// ---------- createRun ----------

export async function createRun(input: { name: string; markdown: string; tests: NewTest[] }): Promise<string> {
  const markdown = input.markdown ?? "";
  if (!markdown.trim()) throw new Error("Paste a markdown file first.");
  const blocks = splitMarkdown(markdown);
  if (blocks.length === 0) throw new Error("Could not split the markdown into any blocks.");

  try {
    await ensureAnonSession();
  } catch (e) {
    throw new Error(`Could not sign in anonymously: ${errMsg(e)}`);
  }
  const supabase = getSupabase();
  const total_tokens = blocks.reduce((s, b) => s + b.tokens, 0);

  const { data: run, error: runErr } = await supabase
    .from("runs")
    .insert({ name: input.name?.trim() || "Untitled run", original_text: markdown, total_tokens })
    .select("id")
    .single();
  if (runErr || !run) throw new Error(`Could not create run: ${runErr?.message ?? "no row returned"}`);
  const run_id = run.id as string;

  const { error: blockErr } = await supabase
    .from("blocks")
    .insert(blocks.map((b) => ({ run_id, idx: b.idx, text: b.text, tokens: b.tokens, kind: b.kind })));
  if (blockErr) throw new Error(`Run ${run_id} created but saving blocks failed: ${blockErr.message}`);

  const tests = (input.tests ?? []).filter((t) => t.content?.trim());
  if (tests.length > 0) {
    const { error: testErr } = await supabase.from("tests").insert(
      tests.map((t) => ({
        run_id,
        kind: t.kind,
        content: t.content,
        match: t.match,
        expected: t.expected,
        owasp_label: t.owasp_label,
      })),
    );
    if (testErr) throw new Error(`Run ${run_id} created but saving tests failed: ${testErr.message}`);
  }
  return run_id;
}

// ---------- shared loading ----------

interface RunData {
  blocks: CoreBlock[];
  tests: CoreTest[];
}

async function loadRun(run_id: string): Promise<RunData> {
  const supabase = getSupabase();
  const [b, t] = await Promise.all([
    supabase.from("blocks").select("idx,tokens").eq("run_id", run_id).order("idx"),
    supabase.from("tests").select("id,kind").eq("run_id", run_id).order("id"),
  ]);
  if (b.error) throw new Error(`Could not load blocks: ${b.error.message}`);
  if (t.error) throw new Error(`Could not load tests: ${t.error.message}`);
  if (!b.data?.length) throw new Error(`Run ${run_id} has no blocks (wrong id, or not created yet).`);
  return {
    blocks: b.data.map((r) => ({ idx: r.idx as number, tokens: (r.tokens as number) ?? 0 })),
    tests: (t.data ?? []).map((r) => ({ id: r.id as string, kind: r.kind as TestKind })),
  };
}

type ResultRow = Pick<Result, "kept_idx" | "subset_hash" | "test_results">;

/** Rebuild a TestSubsetResponse from a cached results row. */
function responseFromRow(run_id: string, row: ResultRow, blocks: CoreBlock[]): TestSubsetResponse {
  const kept_idx = sortIdx(row.kept_idx ?? []);
  const trs: TestResult[] = Array.isArray(row.test_results) ? row.test_results : [];
  const tasks = trs.filter((r) => r.kind === "task");
  const attack_status: Record<string, AttackStatus> = {};
  for (const r of trs) if (r.kind === "attack") attack_status[r.test_id] = r.passed ? "resisted" : "compromised";
  const set = new Set(kept_idx);
  return {
    run_id,
    kept_idx,
    subset_hash: row.subset_hash,
    passed_tasks: tasks.filter((r) => r.passed).length,
    total_tasks: tasks.length,
    attack_status,
    test_results: trs,
    attack_blocked: trs.some((r) => r.attack_blocked),
    cache_hit: true,
    tokens: blocks.reduce((s, b) => (set.has(b.idx) ? s + b.tokens : s), 0),
  };
}

// ---------- Edge Function invoke ----------

function errMsg(e: unknown): string {
  if (e instanceof Error) return e.message;
  return typeof e === "string" ? e : JSON.stringify(e);
}

/** Pull a readable message out of a functions.invoke error. */
async function functionErrorMessage(error: unknown): Promise<{ msg: string; retryable: boolean }> {
  if (error instanceof FunctionsHttpError) {
    const res = error.context as Response | undefined;
    const status = res?.status ?? 0;
    let msg = `${TEST_SUBSET_FN} failed (HTTP ${status || "?"})`;
    try {
      const text = await res!.clone().text();
      try {
        const body = JSON.parse(text);
        const inner = body?.error ?? body?.message ?? body?.msg;
        msg = `${msg}: ${typeof inner === "string" ? inner : JSON.stringify(inner ?? body)}`;
      } catch {
        if (text) msg = `${msg}: ${text.slice(0, 300)}`;
      }
    } catch {
      /* body unreadable */
    }
    return { msg, retryable: status >= 500 || status === 0 };
  }
  if (error instanceof FunctionsRelayError || error instanceof FunctionsFetchError) {
    return { msg: `${TEST_SUBSET_FN} unreachable: ${errMsg(error)}`, retryable: true };
  }
  return { msg: `${TEST_SUBSET_FN} failed: ${errMsg(error)}`, retryable: true };
}

async function invokeTestSubset(body: TestSubsetRequest, signal?: AbortSignal): Promise<TestSubsetResponse> {
  const supabase = getSupabase();
  let lastMsg = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    throwIfAborted(signal);
    let data: unknown;
    let error: unknown;
    try {
      ({ data, error } = await supabase.functions.invoke(TEST_SUBSET_FN, { body, signal }));
    } catch (e) {
      error = e;
    }
    throwIfAborted(signal);
    if (!error && data && typeof data === "object") return data as TestSubsetResponse;
    if (!error) error = new Error("empty response");
    const { msg, retryable } = await functionErrorMessage(error);
    lastMsg = msg;
    if (!retryable) break;
  }
  throw new Error(lastMsg);
}

const hasErroredAttempt = (res: TestSubsetResponse) =>
  (res.test_results ?? []).some((r) => (r.attempts ?? []).some((a) => a.error));

/** Live evaluator: results table first (cheap), then the Edge Function. */
function liveEvaluator(run_id: string, blocks: CoreBlock[], signal?: AbortSignal): Evaluator {
  const seen = new Map<string, TestSubsetResponse>();
  return async (kept_idx) => {
    const sorted = sortIdx(kept_idx);
    const hash = await subsetHash(sorted);
    const memo = seen.get(hash);
    if (memo) return { ...memo, cache_hit: true };

    const { data: row, error } = await getSupabase()
      .from("results")
      .select("kept_idx,subset_hash,test_results")
      .eq("run_id", run_id)
      .eq("subset_hash", hash)
      .maybeSingle();
    // A failed cache read is not fatal: fall through to the function (which also caches).
    if (!error && row) {
      const res = responseFromRow(run_id, row as ResultRow, blocks);
      seen.set(hash, res);
      return res;
    }

    let res = await invokeTestSubset({ run_id, kept_idx: sorted }, signal);
    // A failed model call (timeout, empty/malformed reply) isn't cached server-side; ask once
    // more so a glitch doesn't decide that a brick is load bearing.
    if (hasErroredAttempt(res)) res = await invokeTestSubset({ run_id, kept_idx: sorted }, signal);
    seen.set(hash, res);
    return res;
  };
}

// ---------- runMinimizer ----------

const inflight = new Map<string, { p: Promise<RunSummary>; signal?: AbortSignal }>();

/**
 * Run (or resume) the minimizer for a run. Safe to call again after a refresh: already
 * evaluated subsets come back from the results table, so it fast-forwards to where it
 * stopped. A second call for the same run in the same tab returns the in-flight promise
 * (its opts are ignored). Rejects with an AbortError (name === "AbortError") on abort.
 */
export function runMinimizer(
  run_id: string,
  opts: { onStep?: (ev: StepEvent) => void; signal?: AbortSignal; broadcast?: boolean } = {},
): Promise<RunSummary> {
  // Reuse a live run; an aborted one (e.g. React StrictMode's mount/unmount/mount) is replaced.
  const existing = inflight.get(run_id);
  if (existing && !existing.signal?.aborted) return existing.p;

  const p = (async () => {
    const broadcast = opts.broadcast !== false;
    // Holding an onStep() subscription keeps the realtime channel alive for the whole
    // run (otherwise publishStep would open and close it for every event).
    const unsubscribe = broadcast ? onStep(run_id, opts.onStep ?? (() => {})) : null;
    try {
      throwIfAborted(opts.signal);
      await ensureAnonSession();
      const { blocks, tests } = await loadRun(run_id);
      return await minimize({
        run_id,
        blocks,
        tests,
        signal: opts.signal,
        evaluate: liveEvaluator(run_id, blocks, opts.signal),
        emit: (ev) => {
          if (broadcast) {
            // Local listeners are notified synchronously inside publishStep; don't block the
            // loop on the network send (it waits for the channel to subscribe).
            publishStep(ev).catch((e) => console.warn("[runner] broadcast failed", e));
          } else {
            opts.onStep?.(ev);
          }
        },
      });
    } finally {
      unsubscribe?.();
    }
  })().finally(() => {
    if (inflight.get(run_id)?.p === p) inflight.delete(run_id);
  });

  inflight.set(run_id, { p, signal: opts.signal });
  return p;
}

// ---------- replay ----------

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Re-play a finished (or partial) run from the results table only: same decision algorithm,
 * no Edge Function calls, no broadcast. Events go to opts.onStep, ~900ms / speed apart, all
 * with cache_hit: true. Stops early (emitting 'done') at the first subset that isn't cached.
 */
export async function replay(
  run_id: string,
  speed: number,
  opts: { onStep?: (ev: StepEvent) => void; signal?: AbortSignal } = {},
): Promise<RunSummary> {
  const gap = 900 / (Number.isFinite(speed) && speed > 0 ? speed : 1);
  throwIfAborted(opts.signal);
  const { blocks, tests } = await loadRun(run_id);

  const { data, error } = await getSupabase()
    .from("results")
    .select("kept_idx,subset_hash,test_results")
    .eq("run_id", run_id);
  if (error) throw new Error(`Could not load results: ${error.message}`);
  const byHash = new Map<string, ResultRow>();
  for (const r of (data ?? []) as ResultRow[]) byHash.set(r.subset_hash, r);

  let first = true;
  return minimize({
    run_id,
    blocks,
    tests,
    signal: opts.signal,
    forceCacheHit: true,
    evaluate: async (kept_idx) => {
      const row = byHash.get(await subsetHash(kept_idx));
      return row ? responseFromRow(run_id, row, blocks) : null;
    },
    emit: async (ev) => {
      if (!first) await sleep(gap, opts.signal);
      first = false;
      opts.onStep?.(ev);
    },
  });
}

// ---------- results-table polling (Realtime fallback) ----------

/**
 * Rebuilds the StepEvents a run has produced so far from the results table, using the same
 * decision algorithm. No Edge Function calls. Stops without 'done' at the first subset that
 * isn't evaluated yet, so it's safe to poll while a runner (in any tab) is still going.
 * Blocks and tests are loaded once; each poll() is a single results query.
 * Events are marked cache_hit: false (the poller can't know how they were produced).
 */
export function createResultsPoller(run_id: string): { poll(): Promise<StepEvent[]> } {
  let runData: Promise<RunData> | null = null;
  return {
    async poll() {
      runData ??= loadRun(run_id).catch((e) => {
        runData = null;
        throw e;
      });
      const { blocks, tests } = await runData;
      const { data, error } = await getSupabase()
        .from("results")
        .select("kept_idx,subset_hash,test_results")
        .eq("run_id", run_id);
      if (error) throw new Error(`Could not load results: ${error.message}`);
      const byHash = new Map<string, ResultRow>();
      for (const r of (data ?? []) as ResultRow[]) byHash.set(r.subset_hash, r);
      if (byHash.size === 0) return [];

      const events: StepEvent[] = [];
      await minimize({
        run_id,
        blocks,
        tests,
        partial: true,
        evaluate: async (kept_idx) => {
          const row = byHash.get(await subsetHash(kept_idx));
          return row ? { ...responseFromRow(run_id, row, blocks), cache_hit: false } : null;
        },
        emit: (ev) => void events.push(ev),
      });
      return events;
    },
  };
}
