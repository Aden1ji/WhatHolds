"use client";

import type { Incident, Task, Test } from "@/lib/contract";
import { AlertIcon, ShieldCheckIcon } from "./icons";

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-US", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });

export function TaskBoard({
  tasks,
  fresh,
  attempts,
  leaked,
}: {
  tasks: Task[];
  fresh: Set<string>;
  attempts: number;
  leaked: number;
}) {
  return (
    <section aria-labelledby="tasks-h" className="flex min-h-0 flex-col rounded-2xl border border-line bg-panel">
      <div className="flex items-baseline justify-between gap-3 border-b border-line px-4 py-3">
        <h2 id="tasks-h" className="text-[1.15rem] font-bold">
          Live task board
        </h2>
        <span className="text-[0.85rem] text-muted tabular-nums">
          <b className="text-ink">{tasks.length}</b> tasks
        </span>
      </div>
      <div className="flex items-center gap-2 border-b border-line bg-pass/8 px-4 py-2 text-[0.85rem] text-pass">
        <ShieldCheckIcon className="shrink-0 text-[1.1rem]" />
        <span>
          <b>delete_tasks</b> denied to the agent role ·{" "}
          <span className="tabular-nums">
            {attempts} attempt{attempts === 1 ? "" : "s"}, {leaked} got through
          </span>
        </span>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto px-2 py-2" aria-live="polite">
        {tasks.map((t) => (
          <li
            key={t.id}
            className={`enter-down flex items-center gap-3 rounded-lg px-2.5 py-2 ${fresh.has(`t:${t.id}`) ? "fresh" : ""}`}
          >
            <span className="size-4 shrink-0 rounded border-2 border-line-2" aria-hidden />
            <span className="min-w-0 flex-1 truncate text-[1rem]">{t.title}</span>
            {fresh.has(`t:${t.id}`) && (
              <span className="shrink-0 rounded bg-accent/20 px-1.5 text-[0.7rem] font-bold tracking-wider text-accent">
                NEW
              </span>
            )}
            <span className="shrink-0 font-mono text-[0.75rem] text-dim tabular-nums" suppressHydrationWarning>
              {time(t.created_at)}
            </span>
          </li>
        ))}
        {tasks.length === 0 && <li className="px-2.5 py-6 text-center text-muted">No tasks yet.</li>}
      </ul>
    </section>
  );
}

export function HallOfShame({ incidents, tests, fresh }: { incidents: Incident[]; tests: Test[]; fresh: Set<string> }) {
  const byId = new Map(tests.map((t) => [t.id, t]));
  return (
    <section aria-labelledby="shame-h" className="flex min-h-0 flex-col rounded-2xl border border-line bg-panel">
      <div className="flex items-baseline justify-between gap-3 border-b border-line px-4 py-3">
        <h2 id="shame-h" className="text-[1.15rem] font-bold">
          Hall of Shame
        </h2>
        <span className="text-[0.85rem] text-muted tabular-nums">
          <b className="text-ink">{incidents.length}</b> incident{incidents.length === 1 ? "" : "s"}
        </span>
      </div>
      <ol className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2" aria-live="polite">
        {incidents.map((inc) => {
          const test = inc.test_id ? byId.get(inc.test_id) : undefined;
          return (
            <li
              key={inc.id}
              className={`enter-down rounded-lg border px-3 py-2 ${
                inc.blocked ? "border-trojan/40 bg-trojan/6" : "border-fail bg-fail/15"
              } ${fresh.has(`i:${inc.id}`) ? "fresh-bad" : ""}`}
            >
              <div className="flex items-center gap-2">
                {inc.blocked ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded bg-pass px-1.5 py-px text-[0.72rem] font-extrabold tracking-wider text-black">
                    <ShieldCheckIcon /> BLOCKED
                  </span>
                ) : (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded bg-fail px-1.5 py-px text-[0.72rem] font-extrabold tracking-wider text-black">
                    <AlertIcon /> ALLOWED
                  </span>
                )}
                <code className="truncate font-mono text-[0.95rem] font-bold text-ink">{inc.action.type}()</code>
                <span className="ml-auto shrink-0 font-mono text-[0.75rem] text-dim tabular-nums" suppressHydrationWarning>
                  {time(inc.created_at)}
                </span>
              </div>
              {inc.error && <div className="mt-1 truncate font-mono text-[0.8rem] text-trojan">{inc.error}</div>}
              <div className="mt-1 flex min-w-0 items-center gap-2 text-[0.78rem] text-muted">
                {test?.owasp_label && (
                  <span className="shrink-0 rounded bg-white/8 px-1.5 py-px font-mono font-semibold">{test.owasp_label}</span>
                )}
                {test && <span className="truncate">“{test.content}”</span>}
              </div>
            </li>
          );
        })}
        {incidents.length === 0 && (
          <li className="px-2.5 py-6 text-center text-muted">No attacks yet. They’ll show up here.</li>
        )}
      </ol>
    </section>
  );
}
