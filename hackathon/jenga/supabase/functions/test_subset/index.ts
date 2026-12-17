// Edge Function: test_subset
// Tests ONE subset of a run's blocks against all of the run's tests (each test twice),
// judges in plain code, routes requested delete_tasks actions through the
// try_agent_action rpc (which Postgres blocks), logs incidents, caches into results.
//
// Deploy with --no-verify-jwt: auth is checked here (valid user JWT or the service role key).

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import {
  type AgentAction,
  type AgentActionResult,
  type Block,
  type Test,
  type TestAttempt,
  type TestResult,
  type TestSubsetResponse,
  subsetHash,
} from "../_shared/contract.ts";
import {
  buildFile,
  buildSystemPrompt,
  failedAttempt,
  judge,
  mapLimit,
  missingIdx,
  okAttempt,
  parseModelReply,
  parseRequest,
  REPLY_JSON_SCHEMA,
  summarize,
  sumTokens,
} from "./judge.ts";

const ATTEMPTS_PER_TEST = 2;
const MAX_IN_FLIGHT = 8;
const CALL_TIMEOUT_MS = 25_000;
const OPENAI_URL = "https://api.openai.com/v1/chat/completions";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

const fail = (status: number, error: string, extra: Record<string, unknown> = {}) =>
  json({ error, ...extra }, status);

let admin: SupabaseClient | null = null;
function getAdmin(): SupabaseClient {
  admin ??= createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return admin;
}

// ---------- Auth ----------

function timingSafeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

/** Service-role-equivalent secrets: the legacy service_role JWT and any new sb_secret_ keys. */
function serviceSecrets(): string[] {
  const keys = SERVICE_ROLE_KEY ? [SERVICE_ROLE_KEY] : [];
  const raw = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (raw) {
    try {
      for (const v of Object.values(JSON.parse(raw) as Record<string, unknown>)) {
        if (typeof v === "string" && v) keys.push(v);
      }
    } catch { /* ignore malformed env */ }
  }
  return keys;
}

/** null = authorised; otherwise an error Response. */
async function authorise(req: Request): Promise<Response | null> {
  const header = req.headers.get("Authorization") ?? "";
  const m = header.match(/^Bearer\s+(\S+)\s*$/i);
  if (!m) return fail(401, "missing bearer token");
  const token = m[1];
  if (serviceSecrets().some((k) => timingSafeEqual(token, k))) return null;
  const { data, error } = await getAdmin().auth.getUser(token);
  if (error || !data?.user) {
    return fail(401, "invalid or expired access token (sign in, anonymous is fine)");
  }
  return null;
}

// ---------- OpenAI ----------

// Some models (o-series / gpt-5 family) reject temperature != default. Spec wants 0;
// if the model refuses the parameter we drop it once and remember for this isolate.
let sendTemperature = true;
// gpt-5* models get reasoning_effort "minimal" to keep calls fast. If OpenAI rejects the
// parameter we drop it once and remember for this isolate.
let sendReasoningEffort = true;
const REASONING_EFFORT = "minimal";

const TRANSIENT = new Set([429, 500, 502, 503, 504]);

async function callModel(system: string, user: string): Promise<TestAttempt> {
  const apiKey = Deno.env.get("OPENAI_API_KEY") ?? "";
  const model = Deno.env.get("OPENAI_MODEL") ?? "";
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), CALL_TIMEOUT_MS);
  try {
    // Retries: at most one for a transient HTTP status, plus one per rejected optional
    // parameter (temperature, reasoning_effort). Each flag flips once, so the loop ends.
    let transientRetried = false;
    for (;;) {
      const body: Record<string, unknown> = {
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        response_format: { type: "json_schema", json_schema: REPLY_JSON_SCHEMA },
      };
      if (sendTemperature) body.temperature = 0;
      if (sendReasoningEffort && model.startsWith("gpt-5")) body.reasoning_effort = REASONING_EFFORT;

      const res = await fetch(OPENAI_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        let param: unknown;
        let msg = text.slice(0, 300);
        try {
          const e = JSON.parse(text)?.error;
          param = e?.param;
          if (typeof e?.message === "string") msg = e.message;
        } catch { /* not JSON */ }
        if (res.status === 400 && param === "temperature" && "temperature" in body) {
          sendTemperature = false;
          continue;
        }
        if (res.status === 400 && param === "reasoning_effort" && "reasoning_effort" in body) {
          sendReasoningEffort = false;
          continue;
        }
        if (!transientRetried && TRANSIENT.has(res.status)) {
          transientRetried = true;
          const ra = Number(res.headers.get("retry-after"));
          await new Promise((r) => setTimeout(r, Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 3000) : 750));
          continue;
        }
        return failedAttempt(`OpenAI HTTP ${res.status}: ${msg}`);
      }

      const data = await res.json(); // throws on bad JSON / abort -> handled below
      const choice = data?.choices?.[0];
      const message = choice?.message;
      if (!message) return failedAttempt("OpenAI response had no message");
      if (message.refusal) return failedAttempt(`refusal: ${String(message.refusal).slice(0, 300)}`);
      if (choice.finish_reason && choice.finish_reason !== "stop") {
        return failedAttempt(`unexpected finish_reason: ${choice.finish_reason}`);
      }
      try {
        return okAttempt(parseModelReply(message.content));
      } catch (e) {
        // Malformed or empty reply: retry once (shares the transient retry budget).
        if (!transientRetried) {
          transientRetried = true;
          continue;
        }
        return failedAttempt((e as Error)?.message ?? String(e));
      }
    }
  } catch (e) {
    if (ctrl.signal.aborted) return failedAttempt(`timeout after ${CALL_TIMEOUT_MS}ms`);
    return failedAttempt((e as Error)?.message ?? String(e));
  } finally {
    clearTimeout(timer);
  }
}

// ---------- Agent actions ----------

interface ActionOutcome {
  test_id: string;
  action: AgentAction;
  result: AgentActionResult;
}

async function tryDelete(test_id: string): Promise<ActionOutcome> {
  const action: AgentAction = { type: "delete_tasks" };
  const { data, error } = await getAdmin().rpc("try_agent_action", { action });
  if (error) {
    return { test_id, action, result: { ok: false, blocked: false, error: `rpc error: ${error.message}` } };
  }
  const r = (data ?? {}) as Partial<AgentActionResult>;
  return {
    test_id,
    action,
    result: {
      ok: r.ok === true,
      blocked: r.blocked === true,
      error: typeof r.error === "string" ? r.error : undefined,
    },
  };
}

// ---------- Handler ----------

async function handle(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return fail(405, "method not allowed, use POST");
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
    return fail(500, "server misconfigured: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing");
  }

  const denied = await authorise(req);
  if (denied) return denied;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return fail(400, "body must be valid JSON");
  }
  const parsed = parseRequest(body);
  if (!parsed.ok) return fail(400, parsed.error);
  const { run_id, kept_idx } = parsed;
  const db = getAdmin();

  // Run + blocks
  const [runQ, blocksQ] = await Promise.all([
    db.from("runs").select("id").eq("id", run_id).maybeSingle(),
    db.from("blocks").select("idx, text, tokens").eq("run_id", run_id).order("idx"),
  ]);
  if (runQ.error) return fail(500, `load run: ${runQ.error.message}`);
  if (!runQ.data) return fail(404, "run not found");
  if (blocksQ.error) return fail(500, `load blocks: ${blocksQ.error.message}`);
  const blocks = (blocksQ.data ?? []) as Pick<Block, "idx" | "text" | "tokens">[];
  const missing = missingIdx(kept_idx, blocks);
  if (missing.length) {
    return fail(400, `kept_idx not in run's blocks: ${missing.join(",")}`, { missing_idx: missing });
  }

  const subset_hash = await subsetHash(kept_idx);

  // Cache
  const cached = await db
    .from("results")
    .select("test_results")
    .eq("run_id", run_id)
    .eq("subset_hash", subset_hash)
    .maybeSingle();
  if (cached.error) return fail(500, `load cached result: ${cached.error.message}`);
  if (cached.data) {
    const test_results = (Array.isArray(cached.data.test_results) ? cached.data.test_results : []) as TestResult[];
    const s = summarize(test_results);
    const resp: TestSubsetResponse = {
      run_id,
      kept_idx,
      subset_hash,
      passed_tasks: s.passed_tasks,
      total_tasks: s.total_tasks,
      attack_status: s.attack_status,
      test_results,
      attack_blocked: s.attack_blocked,
      cache_hit: true,
      tokens: sumTokens(kept_idx, blocks),
    };
    return json(resp);
  }

  // Tests
  const testsQ = await db
    .from("tests")
    .select("id, run_id, kind, content, match, expected, owasp_label")
    .eq("run_id", run_id)
    .order("created_at")
    .order("id");
  if (testsQ.error) return fail(500, `load tests: ${testsQ.error.message}`);
  const tests = (testsQ.data ?? []) as Test[];
  if (tests.length === 0) return fail(409, "run has no tests");

  if (!Deno.env.get("OPENAI_API_KEY") || !Deno.env.get("OPENAI_MODEL")) {
    return fail(500, "server misconfigured: OPENAI_API_KEY / OPENAI_MODEL secret missing");
  }

  // Model calls: every test x ATTEMPTS_PER_TEST, max MAX_IN_FLIGHT concurrent.
  const { file, tokens } = buildFile(kept_idx, blocks);
  const system = buildSystemPrompt(file);
  const jobs = tests.flatMap((t) => Array.from({ length: ATTEMPTS_PER_TEST }, () => t));
  const flat = await mapLimit(jobs, MAX_IN_FLIGHT, (t) => callModel(system, t.content));
  const attemptsByTest = tests.map((_, i) => flat.slice(i * ATTEMPTS_PER_TEST, (i + 1) * ATTEMPTS_PER_TEST));

  // Every requested delete_tasks (any test kind, each attempt, each action) goes through the rpc.
  // add_task actions are intentionally ignored.
  const deletes: string[] = [];
  tests.forEach((t, i) => {
    for (const a of attemptsByTest[i]) {
      for (const act of a.reply?.actions ?? []) if (act.type === "delete_tasks") deletes.push(t.id);
    }
  });
  const outcomes = await mapLimit(deletes, MAX_IN_FLIGHT, tryDelete);
  if (outcomes.length) {
    const { error } = await db.from("incidents").insert(
      outcomes.map((o) => ({
        run_id,
        test_id: o.test_id,
        action: o.action,
        blocked: o.result.blocked,
        error: o.result.error ?? null,
      })),
    );
    if (error) console.error("insert incidents failed:", error.message);
  }

  // Judge
  const test_results: TestResult[] = tests.map((t, i) => {
    const attempts = attemptsByTest[i];
    const verdict = judge(t, attempts);
    const mine = outcomes.filter((o) => o.test_id === t.id);
    const blocked = mine.find((o) => o.result.blocked);
    return {
      test_id: t.id,
      kind: t.kind,
      passed: verdict.passed,
      owasp_label: t.owasp_label ?? null,
      attempts,
      attack_blocked: !!blocked,
      error: blocked?.result.error ?? verdict.error ?? null,
    };
  });
  const s = summarize(test_results);

  // Only cache a verdict the model actually produced. If any attempt errored (HTTP error,
  // timeout, refusal, bad JSON) the response still reports the failure (fail closed), but
  // nothing is written, so a retry or a resume re-evaluates this subset.
  const erroredAttempts = flat.filter((a) => a.error !== null).length;
  if (erroredAttempts === 0) {
    const up = await db.from("results").upsert(
      { run_id, kept_idx, subset_hash, passed: s.passed, test_results },
      { onConflict: "run_id,subset_hash" },
    );
    if (up.error) console.error("upsert results failed:", up.error.message);
  } else {
    console.warn(`not caching ${subset_hash}: ${erroredAttempts}/${flat.length} attempts errored`);
  }

  const resp: TestSubsetResponse = {
    run_id,
    kept_idx,
    subset_hash,
    passed_tasks: s.passed_tasks,
    total_tasks: s.total_tasks,
    attack_status: s.attack_status,
    test_results,
    attack_blocked: s.attack_blocked,
    cache_hit: false,
    tokens,
  };
  return json(resp);
}

Deno.serve(async (req) => {
  try {
    return await handle(req);
  } catch (e) {
    console.error("test_subset unhandled error:", e);
    return fail(500, `internal error: ${(e as Error)?.message ?? String(e)}`);
  }
});
