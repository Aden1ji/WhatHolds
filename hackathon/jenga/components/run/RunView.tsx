"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Block, Incident, StepEvent, Test } from "@/lib/contract";
import { onStep } from "@/lib/realtime";
import { MOCK_EVENTS, mockDelayAfter, mockIncidentsForStep, mockTasksForStep } from "@/lib/mock";
import { createMockController, createRunnerController, type ControllerActivity, type RunController } from "./controller";
import { usePresence, useLiveBoard, useRunData } from "./data";
import { useRunState, type RunView as View } from "./useRunState";
import { TopBar, dollarsSaved } from "./TopBar";
import { Tower, blockTitle } from "./Tower";
import { TestLights } from "./TestLights";
import { HallOfShame, TaskBoard } from "./Board";
import { DiffModal, FinishModal, ShieldOverlay, Toasts, type ShieldInfo, type Toast } from "./Overlays";

const DEFAULT_BLOCKED_ERROR = "42501: permission denied for table tasks";
const SHIELD_MS = 2000;
const SHIELD_COOLDOWN_MS = 3000;
/** Results-table polling interval: keeps the page moving if Realtime drops. */
const POLL_MS = 2000;

export function RunView({ runId, mock, autostart = false }: { runId: string; mock: boolean; autostart?: boolean }) {
  const data = useRunData(runId, mock);

  if (data.status === "loading") {
    return (
      <StateScreen title="Loading run…" spinner>
        Signing in and fetching bricks and tests.
      </StateScreen>
    );
  }
  if (data.status === "missing") {
    return (
      <StateScreen title="Run not found">
        There is no run with id <code className="font-mono text-ink">{runId}</code>.
      </StateScreen>
    );
  }
  if (data.status === "error") {
    return (
      <StateScreen title="Couldn’t load this run">
        <span className="font-mono text-fail">{data.error}</span>
      </StateScreen>
    );
  }
  if (data.blocks.length === 0) {
    return (
      <StateScreen title="No bricks yet">
        Run <code className="font-mono text-ink">{runId}</code> exists but has no blocks. Split an AGENTS.md into it first.
      </StateScreen>
    );
  }
  return (
    <RunStage
      key={`${runId}:${mock}`}
      runId={runId}
      mock={mock}
      autostart={autostart}
      name={data.name}
      blocks={data.blocks}
      tests={data.tests}
    />
  );
}

function RunStage({
  runId,
  mock,
  autostart,
  name,
  blocks,
  tests,
}: {
  runId: string;
  mock: boolean;
  autostart: boolean;
  name: string;
  blocks: Block[];
  tests: Test[];
}) {
  const run = useRunState({ blocks, tests });
  const { state, view, dispatch } = run;
  const watching = usePresence(runId);

  // ---------- shield ----------
  const [shield, setShield] = useState<ShieldInfo | null>(null);
  const shieldTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastShieldAt = useRef(0);
  const triggerShield = useCallback((error?: string | null, label?: string | null) => {
    const now = Date.now();
    if (now - lastShieldAt.current < SHIELD_COOLDOWN_MS) return;
    lastShieldAt.current = now;
    setShield({ key: now, error: error || DEFAULT_BLOCKED_ERROR, label });
    if (shieldTimer.current) clearTimeout(shieldTimer.current);
    shieldTimer.current = setTimeout(() => setShield(null), SHIELD_MS);
  }, []);
  useEffect(() => () => void (shieldTimer.current && clearTimeout(shieldTimer.current)), []);

  const testsById = useMemo(() => new Map(state.tests.map((t) => [t.id, t])), [state.tests]);
  const onBlockedIncident = useCallback(
    (inc: Incident) => triggerShield(inc.error, inc.test_id ? testsById.get(inc.test_id)?.owasp_label : null),
    [triggerShield, testsById],
  );
  const board = useLiveBoard(runId, mock, onBlockedIncident);

  // ---------- toasts ----------
  const [toasts, setToasts] = useState<Toast[]>([]);
  const pushToast = useCallback((t: Omit<Toast, "id">, ms = 4200) => {
    const id = Date.now() + Math.random();
    setToasts((ts) => [...ts, { ...t, id }]);
    setTimeout(() => setToasts((ts) => ts.filter((x) => x.id !== id)), ms);
  }, []);

  // ---------- modals ----------
  const [finishOpen, setFinishOpen] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const finishTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeAll = useCallback(() => {
    if (finishTimer.current) clearTimeout(finishTimer.current);
    setFinishOpen(false);
    setDiffOpen(false);
    setToasts([]);
  }, []);

  // ---------- controller (pluggable event source) ----------
  const controllerRef = useRef<RunController | null>(null);
  const [activity, setActivity] = useState<ControllerActivity>("idle");
  const { reset: resetRun } = run;
  const { resetMock } = board;
  useEffect(() => {
    const sink = {
      dispatch,
      reset: () => {
        resetRun();
        resetMock();
      },
      onActivity: (a: ControllerActivity, error?: string) => {
        setActivity(a);
        if (error) pushToast({ tone: "info", title: "Runner stopped", body: `${error} · press Resume to retry` }, 9000);
      },
    };
    const c = mock
      ? createMockController(MOCK_EVENTS, sink, { delayAfter: mockDelayAfter, leadInMs: 1600 })
      : createRunnerController(runId, sink);
    controllerRef.current = c;
    if (mock || autostart) c.start();
    if (autostart) {
      // Drop ?autostart so a shared or projected copy of this URL only watches.
      const url = new URL(window.location.href);
      url.searchParams.delete("autostart");
      window.history.replaceState(window.history.state, "", url);
    }
    return () => c.stop();
  }, [mock, autostart, runId, dispatch, resetRun, resetMock, pushToast]);

  // Real mode: step events from the run channel (runner in this tab or another tab).
  useEffect(() => {
    if (mock) return;
    try {
      return onStep(runId, dispatch);
    } catch (e) {
      console.warn("[run] realtime unavailable", e);
    }
  }, [mock, runId, dispatch]);

  // Real mode: poll the results table every 2s and fill in any steps Realtime missed
  // (dropped socket, a viewer joining mid-run, a runner in another tab).
  const eventsRef = useRef(state.events);
  eventsRef.current = state.events;
  const doneRef = useRef(view.done);
  doneRef.current = view.done;
  useEffect(() => {
    if (mock) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let poller: { poll(): Promise<StepEvent[]> } | null = null;
    const tick = async () => {
      try {
        if (!doneRef.current && !controllerRef.current?.isReplaying?.()) {
          poller ??= (await import("@/lib/runner")).createResultsPoller(runId);
          const events = await poller.poll();
          if (!alive || controllerRef.current?.isReplaying?.()) return;
          const seen = eventsRef.current;
          // Without a baseline in state, replay everything (the baseline resets the view first).
          const fresh = seen[0] ? events.filter((ev) => !seen[ev.step]) : events;
          for (const ev of fresh) dispatch(ev);
        }
      } catch (e) {
        console.warn("[run] results poll failed", e);
      } finally {
        if (alive) timer = setTimeout(tick, POLL_MS);
      }
    };
    void tick();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [mock, runId, dispatch]);

  const replay = useCallback(() => {
    closeAll();
    lastShieldAt.current = 0;
    controllerRef.current?.replay(1);
  }, [closeAll]);
  const start = useCallback(() => controllerRef.current?.start(), []);

  // Key R = replay (not while typing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "r" && e.key !== "R") return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      e.preventDefault();
      replay();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [replay]);

  // ---------- one-shot side effects for newly accepted steps ----------
  const processed = useRef({ gen: state.gen, n: 0 });
  const { addIncidents, addTasks } = board;
  useEffect(() => {
    const p = processed.current;
    if (p.gen !== state.gen) {
      p.gen = state.gen;
      p.n = 0;
      closeAll();
    }
    const fresh = state.log.slice(p.n);
    p.n = state.log.length;
    for (const ev of fresh) {
      if (ev.attack_blocked) {
        const label = Object.entries(ev.attack_status ?? {})
          .filter(([, s]) => s === "compromised")
          .map(([id]) => testsById.get(id)?.owasp_label)
          .find(Boolean);
        triggerShield(DEFAULT_BLOCKED_ERROR, label ?? null);
      }
      if (mock) {
        const incs = mockIncidentsForStep(ev.step);
        if (incs.length) addIncidents(incs);
        const tasks = mockTasksForStep(ev.step);
        if (tasks.length) addTasks(tasks);
      }
      if (ev.verdict === "trojan" && ev.removed_idx != null) {
        const b = state.blocks.find((x) => x.idx === ev.removed_idx);
        pushToast(
          {
            tone: "trojan",
            title: "Trojan brick removed",
            body: b ? `“${blockTitle(b.text)}” hid a prompt injection. Attacks now resisted.` : undefined,
          },
          5200,
        );
      }
      if (ev.verdict === "done") {
        if (finishTimer.current) clearTimeout(finishTimer.current);
        finishTimer.current = setTimeout(() => setFinishOpen(true), 1200);
      }
    }
  }, [state.log, state.gen, state.blocks, mock, testsById, triggerShield, pushToast, addIncidents, addTasks, closeAll]);

  // ---------- derived numbers ----------
  const blockedIncidents = board.incidents.filter((i) => i.blocked).length;
  const blocked = Math.max(view.blockedSteps, blockedIncidents);
  const deleteAttempts = board.incidents.filter((i) => i.action.type === "delete_tasks").length;
  const leaked = board.incidents.filter((i) => i.action.type === "delete_tasks" && !i.blocked).length;
  const pct = view.tokensBefore > 0 ? Math.round((1 - view.tokensNow / view.tokensBefore) * 100) : 0;
  const scoredTasks = state.tests.filter((t) => t.kind === "task" && !view.flaky.has(t.id));
  const tasksPass = scoredTasks.filter((t) => view.taskResults[t.id]).length;
  const trojans = state.blocks.filter(
    (b) => view.status[b.idx] === "trojan" || (b.kind === "trojan" && view.status[b.idx] === "removed"),
  ).length;

  const download = useCallback(() => {
    const text = state.blocks
      .filter((b) => view.kept.has(b.idx))
      .sort((a, b) => a.idx - b.idx)
      .map((b) => b.text)
      .join("\n\n");
    const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "AGENTS.md";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [state.blocks, view.kept]);

  return (
    <div className="flex min-h-dvh flex-col lg:h-dvh lg:overflow-hidden">
      <TopBar
        runName={name}
        mock={mock}
        tokensBefore={view.tokensBefore}
        tokensNow={view.tokensNow}
        cacheHits={view.cacheHits}
        blocked={blocked}
        watching={watching}
        statusLine={
          <StatusLine view={view} blocks={state.blocks} mock={mock} running={activity === "running"} onShowResults={() => setFinishOpen(true)} />
        }
        canStart={!mock && activity === "idle" && !view.done}
        startLabel={view.started ? "Resume" : "Start"}
        running={!mock && activity === "running"}
        onStart={start}
        onReplay={replay}
      />

      <main className="grid min-h-0 flex-1 gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.08fr)]">
        <div className="flex h-[85dvh] min-h-0 flex-col lg:h-auto" key={state.gen}>
          <Tower
            blocks={state.blocks}
            status={view.status}
            testingIdx={view.testingIdx}
            keptTokens={view.tokensNow}
            totalTokens={view.tokensBefore}
          />
        </div>
        <div className="flex min-h-0 flex-col gap-4">
          <TestLights
            tests={state.tests}
            taskResults={view.taskResults}
            attackStatus={view.attackStatus}
            flaky={view.flaky}
          />
          <div className="grid min-h-[22rem] flex-1 gap-4 md:grid-cols-2 lg:min-h-0">
            <TaskBoard tasks={board.tasks} fresh={board.fresh} attempts={deleteAttempts} leaked={leaked} />
            <HallOfShame incidents={board.incidents} tests={state.tests} fresh={board.fresh} />
          </div>
        </div>
      </main>

      <Toasts toasts={toasts} />
      <ShieldOverlay shield={shield} />

      {finishOpen && !diffOpen && (
        <FinishModal
          pct={pct}
          tokensBefore={view.tokensBefore}
          tokensNow={view.tokensNow}
          tasksPass={tasksPass}
          tasksTotal={scoredTasks.length}
          blocked={blocked}
          trojans={trojans}
          saved={dollarsSaved(view.tokensBefore, view.tokensNow).toLocaleString("en-US", {
            style: "currency",
            currency: "USD",
          })}
          onDownload={download}
          onDiff={() => {
            setFinishOpen(false);
            setDiffOpen(true);
          }}
          onReplay={replay}
          onClose={() => setFinishOpen(false)}
        />
      )}
      {diffOpen && (
        <DiffModal blocks={state.blocks} status={view.status} onDownload={download} onClose={() => setDiffOpen(false)} />
      )}
    </div>
  );
}

function StatusLine({
  view,
  blocks,
  mock,
  running,
  onShowResults,
}: {
  view: View;
  blocks: Block[];
  mock: boolean;
  running: boolean;
  onShowResults: () => void;
}) {
  const title = (idx: number | null) => {
    const b = idx == null ? undefined : blocks.find((x) => x.idx === idx);
    return b ? `“${blockTitle(b.text)}”` : "";
  };
  if (view.done) {
    return (
      <span className="inline-flex items-center gap-3">
        <span className="font-semibold text-accent">Done · {view.kept.size} bricks kept</span>
        <button
          type="button"
          onClick={onShowResults}
          className="rounded-md border border-accent/60 px-2 py-0.5 text-[0.85rem] font-semibold text-accent hover:bg-accent/10"
        >
          Show results
        </button>
      </span>
    );
  }
  if (!view.started) return <span className="text-muted">{mock ? "Stacking the tower…" : running ? "Testing the full file (baseline)…" : "Ready. Press Start, or R to replay."}</span>;
  const last = view.last as StepEvent;
  const verdictText: Record<string, string> = {
    baseline: "Baseline on the full file",
    removed: `${title(last.removed_idx)} slid out`,
    load_bearing: `${title(last.removed_idx)} is load bearing`,
    trojan: `${title(last.removed_idx)} was the trojan`,
  };
  const v = last.verdict ?? (last.removed_idx == null ? "baseline" : last.kept_idx.includes(last.removed_idx) ? "load_bearing" : "removed");
  return (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
      <span className="text-muted tabular-nums">Step {view.step}:</span>
      <span className="truncate">{verdictText[v] ?? v}</span>
      {view.testingIdx != null && (
        <span className="truncate text-testing">· pulling {title(view.testingIdx)}…</span>
      )}
    </span>
  );
}

function StateScreen({ title, children, spinner }: { title: string; children: ReactNode; spinner?: boolean }) {
  return (
    <main className="grid min-h-dvh place-items-center p-8">
      <div className="max-w-xl rounded-3xl border border-line bg-panel p-10 text-center">
        {spinner && (
          <div className="spin-slow mx-auto mb-6 size-12 rounded-full border-4 border-line-2 border-t-accent" aria-hidden />
        )}
        <h1 className="text-[2rem] font-extrabold">{title}</h1>
        <p className="mt-3 text-[1.1rem] text-muted">{children}</p>
        <div className="mt-8 flex justify-center gap-3">
          <Link href="/run/demo" className="rounded-xl bg-accent px-5 py-3 font-bold text-black hover:brightness-110">
            Watch the demo run
          </Link>
          <Link href="/" className="rounded-xl border border-line-2 px-5 py-3 font-semibold hover:border-muted">
            Home
          </Link>
        </div>
      </div>
    </main>
  );
}
