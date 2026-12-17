"use client";

import { useCallback, useMemo, useReducer } from "react";
import type { AttackStatus, Block, StepEvent, Test } from "@/lib/contract";

/**
 * All run state lives here. Events are stored keyed by `step`, so dispatching the same
 * step twice (resume, double delivery via onStep + controller) is a no-op. Everything the
 * UI shows is derived from that map, so counts can't drift. A step-0 baseline arriving
 * after later steps starts a fresh run (gen++), which also remounts the tower.
 */

export type BrickStatus = "idle" | "removed" | "load_bearing" | "trojan";

export interface RunState {
  /** Bumped on every reset; used as a React key to re-animate from scratch. */
  gen: number;
  blocks: Block[];
  tests: Test[];
  events: Record<number, StepEvent>;
  /** Newly accepted events in arrival order (for one-shot side effects: shield, toasts). */
  log: StepEvent[];
}

type Action =
  | { type: "init"; blocks: Block[]; tests: Test[] }
  | { type: "event"; ev: StepEvent }
  | { type: "reset" };

const initial: RunState = { gen: 0, blocks: [], tests: [], events: {}, log: [] };

function isBaseline(ev: StepEvent) {
  return ev.step === 0 || ev.verdict === "baseline";
}

function reducer(state: RunState, action: Action): RunState {
  switch (action.type) {
    case "init":
      return { ...state, blocks: [...action.blocks].sort((a, b) => a.idx - b.idx), tests: action.tests };
    case "reset":
      return { ...state, gen: state.gen + 1, events: {}, log: [] };
    case "event": {
      const ev = action.ev;
      if (state.events[ev.step]) {
        // Duplicate step. A baseline after later steps means a brand new pass: start over.
        const hasLater = Object.keys(state.events).some((k) => Number(k) > 0);
        if (!(isBaseline(ev) && hasLater)) return state;
        return { ...state, gen: state.gen + 1, events: { [ev.step]: ev }, log: [ev] };
      }
      if (isBaseline(ev) && Object.keys(state.events).length > 0) {
        return { ...state, gen: state.gen + 1, events: { [ev.step]: ev }, log: [ev] };
      }
      return { ...state, events: { ...state.events, [ev.step]: ev }, log: [...state.log, ev] };
    }
  }
}

export interface RunView {
  tokensBefore: number;
  tokensNow: number;
  kept: Set<number>;
  status: Record<number, BrickStatus>;
  /** Brick the runner is (predicted to be) testing right now: biggest undecided kept brick. */
  testingIdx: number | null;
  /** Brick decided by the most recent event. */
  lastIdx: number | null;
  taskResults: Record<string, boolean>;
  attackStatus: Record<string, AttackStatus>;
  flaky: Set<string>;
  cacheHits: number;
  blockedSteps: number;
  started: boolean;
  done: boolean;
  step: number | null;
  last: StepEvent | null;
}

export function deriveView(state: RunState): RunView {
  const { blocks } = state;
  const tokensBefore = blocks.reduce((s, b) => s + b.tokens, 0);
  const evs = Object.values(state.events).sort((a, b) => a.step - b.step);
  const status: Record<number, BrickStatus> = {};
  for (const b of blocks) status[b.idx] = "idle";
  let kept = new Set(blocks.map((b) => b.idx));
  let taskResults: Record<string, boolean> = {};
  let attackStatus: Record<string, AttackStatus> = {};
  const flaky = new Set<string>();
  let cacheHits = 0;
  let blockedSteps = 0;
  let done = false;

  for (const ev of evs) {
    if (ev.cache_hit) cacheHits++;
    if (ev.attack_blocked) blockedSteps++;
    if (ev.verdict === "done") done = true;
    ev.flaky_test_ids?.forEach((id) => flaky.add(id));
    if (ev.task_results) taskResults = ev.task_results;
    if (ev.attack_status) attackStatus = ev.attack_status;
    kept = new Set(ev.kept_idx);
    const r = ev.removed_idx;
    if (r != null) {
      const v = ev.verdict ?? (ev.kept_idx.includes(r) ? "load_bearing" : "removed");
      status[r] = v === "trojan" ? "trojan" : v === "load_bearing" ? "load_bearing" : "removed";
    }
    // Anything no longer kept but never announced is treated as removed.
    for (const b of blocks) if (!kept.has(b.idx) && status[b.idx] === "idle") status[b.idx] = "removed";
  }

  const last = evs.at(-1) ?? null;
  let testingIdx: number | null = null;
  if (evs.length > 0 && !done) {
    const candidates = blocks
      .filter((b) => kept.has(b.idx) && status[b.idx] === "idle")
      .sort((a, b) => b.tokens - a.tokens || a.idx - b.idx);
    testingIdx = candidates[0]?.idx ?? null;
  }

  return {
    tokensBefore,
    tokensNow: last ? last.tokens_now : tokensBefore,
    kept,
    status,
    testingIdx,
    lastIdx: last?.removed_idx ?? null,
    taskResults,
    attackStatus,
    flaky,
    cacheHits,
    blockedSteps,
    started: evs.length > 0,
    done,
    step: last?.step ?? null,
    last,
  };
}

export function useRunState(seed?: { blocks: Block[]; tests: Test[] }) {
  const [state, send] = useReducer(reducer, seed, (sd) =>
    sd ? reducer(initial, { type: "init", blocks: sd.blocks, tests: sd.tests }) : initial,
  );
  const dispatch = useCallback((ev: StepEvent) => send({ type: "event", ev }), []);
  const reset = useCallback(() => send({ type: "reset" }), []);
  const init = useCallback((blocks: Block[], tests: Test[]) => send({ type: "init", blocks, tests }), []);
  const view = useMemo(() => deriveView(state), [state]);
  return { state, view, dispatch, reset, init };
}
