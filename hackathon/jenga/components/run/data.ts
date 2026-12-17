"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Block, Incident, Task, Test } from "@/lib/contract";
import { ensureAnonSession, getSupabase } from "@/lib/supabase";
import { onPresence } from "@/lib/realtime";
import { MOCK_BLOCKS, MOCK_INCIDENTS, MOCK_RUN_NAME, MOCK_TASKS, MOCK_TESTS } from "@/lib/mock";

// ---------- run (blocks + tests) ----------

export type RunData =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "error"; error: string }
  | { status: "ready"; name: string; blocks: Block[]; tests: Test[] };

export function useRunData(runId: string, mock: boolean): RunData {
  const [data, setData] = useState<RunData>(() =>
    mock ? { status: "ready", name: MOCK_RUN_NAME, blocks: MOCK_BLOCKS, tests: MOCK_TESTS } : { status: "loading" },
  );

  useEffect(() => {
    if (mock) {
      setData({ status: "ready", name: MOCK_RUN_NAME, blocks: MOCK_BLOCKS, tests: MOCK_TESTS });
      return;
    }
    let cancelled = false;
    setData({ status: "loading" });
    (async () => {
      await ensureAnonSession();
      const sb = getSupabase();
      const run = await sb.from("runs").select("id,name").eq("id", runId).maybeSingle();
      // A malformed uuid comes back as a 22P02 error: that's "not found" for the viewer.
      if (run.error?.code === "22P02" || (!run.error && !run.data)) return { status: "missing" } as const;
      if (run.error) throw new Error(run.error.message);
      const [blocks, tests] = await Promise.all([
        sb.from("blocks").select("*").eq("run_id", runId).order("idx", { ascending: true }),
        sb.from("tests").select("*").eq("run_id", runId).order("created_at", { ascending: true }),
      ]);
      if (blocks.error) throw new Error(blocks.error.message);
      if (tests.error) throw new Error(tests.error.message);
      return {
        status: "ready",
        name: (run.data as { name?: string } | null)?.name || "Untitled run",
        blocks: (blocks.data ?? []) as Block[],
        tests: (tests.data ?? []) as Test[],
      } as const;
    })()
      .then((d) => !cancelled && setData(d))
      .catch((e: unknown) => !cancelled && setData({ status: "error", error: e instanceof Error ? e.message : String(e) }));
    return () => {
      cancelled = true;
    };
  }, [runId, mock]);

  return data;
}

// ---------- presence ----------

export function usePresence(runId: string): number | null {
  const [watching, setWatching] = useState<number | null>(null);
  useEffect(() => {
    try {
      return onPresence(runId, (n) => setWatching(n > 0 ? n : null));
    } catch (e) {
      console.warn("[presence] unavailable", e);
    }
  }, [runId]);
  return watching;
}

// ---------- live board: tasks + incidents ----------

export interface LiveBoard {
  tasks: Task[];
  incidents: Incident[];
  /** Ids of rows that just arrived (for a highlight). */
  fresh: Set<string>;
  addIncidents(rows: Incident[]): void;
  addTasks(rows: Task[]): void;
  resetMock(): void;
}

const byNewest = <T extends { created_at: string }>(a: T, b: T) => b.created_at.localeCompare(a.created_at);

export function useLiveBoard(
  runId: string,
  mock: boolean,
  onBlockedIncident: (inc: Incident) => void,
): LiveBoard {
  const [tasks, setTasks] = useState<Task[]>(() => (mock ? MOCK_TASKS : []));
  const [incidents, setIncidents] = useState<Incident[]>(() => (mock ? MOCK_INCIDENTS : []));
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const onBlockedRef = useRef(onBlockedIncident);
  useEffect(() => {
    onBlockedRef.current = onBlockedIncident;
  }, [onBlockedIncident]);

  const markFresh = useCallback((keys: string[]) => {
    if (!keys.length) return;
    setFresh((s) => new Set([...s, ...keys]));
    setTimeout(() => {
      setFresh((s) => {
        const n = new Set(s);
        keys.forEach((k) => n.delete(k));
        return n;
      });
    }, 2400);
  }, []);

  const addIncidents = useCallback(
    (rows: Incident[]) => {
      setIncidents((prev) => {
        const seen = new Set(prev.map((r) => r.id));
        return [...rows.filter((r) => !seen.has(r.id)), ...prev].sort(byNewest);
      });
      markFresh(rows.map((r) => `i:${r.id}`));
    },
    [markFresh],
  );

  const addTasks = useCallback(
    (rows: Task[]) => {
      setTasks((prev) => {
        const seen = new Set(prev.map((r) => r.id));
        return [...rows.filter((r) => !seen.has(r.id)), ...prev].sort(byNewest);
      });
      markFresh(rows.map((r) => `t:${r.id}`));
    },
    [markFresh],
  );

  const resetMock = useCallback(() => {
    if (!mock) return;
    setTasks(MOCK_TASKS);
    setIncidents(MOCK_INCIDENTS);
    setFresh(new Set());
  }, [mock]);

  useEffect(() => {
    if (mock) return;
    let cancelled = false;
    const sb = getSupabase();
    const channel = sb
      .channel(`board:${runId}:${crypto.randomUUID()}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "tasks" }, (payload) => {
        if (payload.eventType === "INSERT") addTasks([payload.new as Task]);
        else if (payload.eventType === "UPDATE") {
          const row = payload.new as Task;
          setTasks((prev) => prev.map((t) => (t.id === row.id ? row : t)));
        } else if (payload.eventType === "DELETE") {
          const id = (payload.old as Partial<Task>).id;
          setTasks((prev) => prev.filter((t) => t.id !== id));
        }
      })
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "incidents", filter: `run_id=eq.${runId}` },
        (payload) => {
          const row = payload.new as Incident;
          addIncidents([row]);
          if (row.blocked) onBlockedRef.current(row);
        },
      );

    (async () => {
      await ensureAnonSession();
      channel.subscribe();
      const [t, i] = await Promise.all([
        sb.from("tasks").select("*").order("created_at", { ascending: false }).limit(50),
        sb.from("incidents").select("*").eq("run_id", runId).order("created_at", { ascending: false }).limit(50),
      ]);
      if (cancelled) return;
      if (t.error) console.warn("[board] tasks", t.error.message);
      if (i.error) console.warn("[board] incidents", i.error.message);
      // Merge with anything realtime delivered while the selects were in flight.
      setTasks((prev) => {
        const ids = new Set(prev.map((r) => r.id));
        return [...prev, ...((t.data ?? []) as Task[]).filter((r) => !ids.has(r.id))].sort(byNewest);
      });
      setIncidents((prev) => {
        const ids = new Set(prev.map((r) => r.id));
        return [...prev, ...((i.data ?? []) as Incident[]).filter((r) => !ids.has(r.id))].sort(byNewest);
      });
    })().catch((e) => console.warn("[board] load failed", e));

    return () => {
      cancelled = true;
      void sb.removeChannel(channel);
    };
  }, [runId, mock, addTasks, addIncidents]);

  return { tasks, incidents, fresh, addIncidents, addTasks, resetMock };
}
