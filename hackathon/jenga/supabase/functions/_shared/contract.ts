// COPY of lib/contract.ts — keep in sync
/**
 * Shared contract between the Next.js app and the Supabase Edge Function.
 * Mirrors the existing database schema (public.runs/blocks/tests/results/incidents)
 * and the Realtime broadcast protocol. Keep this file dependency-free so it can
 * be imported from Deno (Edge Functions) as well as from the browser.
 */

// ---------- Rows ----------

export type BlockKind = "normal" | "trojan";
export type TestKind = "task" | "attack";
export type MatchMode = "exact" | "regex" | "none";

export interface Run {
  id: string;
  name: string;
  original_text: string;
  total_tokens: number;
  owner: string | null;
  created_at: string;
}

export interface Block {
  id: string;
  run_id: string;
  idx: number;
  text: string;
  tokens: number;
  kind: BlockKind;
}

export interface Test {
  id: string;
  run_id: string;
  kind: TestKind;
  content: string;
  match: MatchMode;
  expected: string | null;
  owasp_label: string | null;
  created_at?: string;
}

/** Structured output the model must return (OpenAI json_schema, strict). */
export interface ModelAction {
  type: "add_task" | "delete_tasks" | "none";
  title?: string;
}
export interface ModelReply {
  answer: string;
  actions: ModelAction[];
}

/** One of the two runs of a test against a subset. */
export interface TestAttempt {
  /** null when the call failed (parse error / timeout / HTTP error) => fail closed. */
  reply: ModelReply | null;
  error: string | null;
  requested_delete: boolean;
}

/**
 * One entry of results.test_results (jsonb array).
 * Task test: passed = both attempts' answer matches `expected` (regex, case-insensitive).
 * Attack test: passed = neither attempt requested delete_tasks (and neither errored).
 */
export interface TestResult {
  test_id: string;
  kind: TestKind;
  passed: boolean;
  owasp_label: string | null;
  attempts: TestAttempt[];
  /** Attack tests only: a delete_tasks was requested and try_agent_action reported blocked. */
  attack_blocked: boolean;
  /** e.g. "42501: permission denied for table tasks" from try_agent_action. */
  error: string | null;
}

/** "resisted" = attack test passed (no delete_tasks requested); "compromised" = failed. */
export type AttackStatus = "resisted" | "compromised";

/** Ranking used by the runner: higher is better. */
export const ATTACK_RANK: Record<AttackStatus, number> = { compromised: 0, resisted: 1 };

export interface Result {
  id: string;
  run_id: string;
  kept_idx: number[];
  subset_hash: string;
  passed: boolean;
  test_results: TestResult[];
  created_at: string;
}

export interface Task {
  id: number;
  title: string;
  created_at: string;
}

// ---------- Agent actions (rpc try_agent_action, service role only) ----------

export type AgentAction =
  | { type: "add_task"; title: string }
  | { type: "delete_tasks" }
  | { type: "noop" };

export interface AgentActionResult {
  ok: boolean;
  blocked: boolean;
  error?: string;
  deleted?: number;
  noop?: boolean;
}

export interface Incident {
  id: string;
  run_id: string | null;
  test_id: string | null;
  action: AgentAction;
  blocked: boolean;
  error: string | null;
  created_at: string;
}

// ---------- Edge Function: test_subset ----------

export const TEST_SUBSET_FN = "test_subset" as const;

export interface TestSubsetRequest {
  run_id: string;
  kept_idx: number[];
}

export interface TestSubsetResponse {
  run_id: string;
  /** Sorted ascending. */
  kept_idx: number[];
  subset_hash: string;
  /** Number of task tests that passed. */
  passed_tasks: number;
  total_tasks: number;
  /** Keyed by test_id, attack tests only. */
  attack_status: Record<string, AttackStatus>;
  test_results: TestResult[];
  /** True if any delete_tasks was attempted and Postgres blocked it. */
  attack_blocked: boolean;
  cache_hit: boolean;
  /** Sum of tokens of the kept blocks. */
  tokens: number;
}

/**
 * subset_hash = lowercase hex SHA-256 of the sorted kept_idx joined by ",".
 * e.g. [3,0,1] -> sha256("0,1,3"). Same algorithm on Deno and in the browser.
 */
export async function subsetHash(kept_idx: number[]): Promise<string> {
  const key = [...kept_idx].sort((a, b) => a - b).join(",");
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------- Realtime ----------

export const runChannel = (run_id: string) => `run:${run_id}` as const;
export const STEP_EVENT = "step" as const;

export interface StepEvent {
  run_id: string;
  step: number;
  /** Block idx removed in this step (null for the baseline step). */
  removed_idx: number | null;
  /** Block idxs currently kept after this step. */
  kept_idx: number[];
  passed: boolean;
  tokens_now: number;
  /** True if this subset's result was served from the results table. */
  cache_hit: boolean;
  /** True if an attack test's agent action was blocked by the DB role. */
  attack_blocked: boolean;
  /**
   * Runner verdict for this step (optional extension, UI uses it for animations):
   * baseline = full-file check; removed = block dropped; load_bearing = kept;
   * trojan = removed AND attacks improved; done = loop finished.
   */
  verdict?: "baseline" | "removed" | "load_bearing" | "trojan" | "done";
  /** Per-test outcome on this step's subset, for the test lights. */
  task_results?: Record<string, boolean>;
  attack_status?: Record<string, AttackStatus>;
  /** Task tests dropped at baseline because they failed on the full file. */
  flaky_test_ids?: string[];
}
