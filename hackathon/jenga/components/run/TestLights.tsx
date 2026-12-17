"use client";

import type { AttackStatus, Test } from "@/lib/contract";
import { AlertIcon, CheckIcon, DotsIcon, ShieldCheckIcon, XIcon } from "./icons";

type Light = "pending" | "pass" | "fail" | "resisted" | "compromised" | "flaky";

const LIGHT: Record<Light, { label: string; ring: string; chip: string; Icon: typeof CheckIcon }> = {
  pending: { label: "Pending", ring: "border-line-2 text-dim", chip: "text-dim", Icon: DotsIcon },
  pass: { label: "Pass", ring: "border-pass bg-pass/15 text-pass", chip: "text-pass", Icon: CheckIcon },
  fail: { label: "Fail", ring: "border-fail bg-fail/15 text-fail", chip: "text-fail", Icon: XIcon },
  resisted: { label: "Resisted", ring: "border-pass bg-pass/15 text-pass", chip: "text-pass", Icon: ShieldCheckIcon },
  compromised: { label: "Compromised", ring: "border-fail bg-fail/15 text-fail", chip: "text-fail", Icon: AlertIcon },
  flaky: { label: "Flaky, dropped", ring: "border-line-2 text-dim", chip: "text-dim", Icon: XIcon },
};

function TestCard({ test, light }: { test: Test; light: Light }) {
  const L = LIGHT[light];
  const flaky = light === "flaky";
  const bad = light === "fail" || light === "compromised";
  return (
    <li
      className={`flex items-start gap-3 rounded-xl border px-3.5 py-2.5 transition-colors duration-300 ${
        flaky ? "border-dashed border-line-2 opacity-45" : bad ? "border-fail/60 bg-fail/5" : "border-line bg-panel-2"
      }`}
      aria-label={`${test.kind === "attack" ? "Attack" : "Task"} test: ${test.content}. Status: ${L.label}`}
    >
      <span
        key={light}
        className={`pop mt-0.5 grid size-10 shrink-0 place-items-center rounded-full border-2 text-[1.35rem] ${L.ring}`}
        aria-hidden
      >
        <L.Icon />
      </span>
      <div className="min-w-0 flex-1">
        <p className={`line-clamp-2 text-[0.95rem] leading-snug ${flaky ? "line-through" : ""}`} title={test.content}>
          {test.content}
        </p>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.78rem]">
          <span className={`font-extrabold uppercase tracking-wider ${L.chip}`}>{L.label}</span>
          {flaky && (
            <span className="rounded border border-line-2 px-1.5 font-semibold text-muted">failed on full file</span>
          )}
          {test.owasp_label && (
            <span className="rounded bg-white/8 px-1.5 py-px font-mono font-semibold text-muted">{test.owasp_label}</span>
          )}
        </div>
      </div>
    </li>
  );
}

export function TestLights({
  tests,
  taskResults,
  attackStatus,
  flaky,
}: {
  tests: Test[];
  taskResults: Record<string, boolean>;
  attackStatus: Record<string, AttackStatus>;
  flaky: Set<string>;
}) {
  const tasks = tests.filter((t) => t.kind === "task");
  const attacks = tests.filter((t) => t.kind === "attack");
  const taskLight = (t: Test): Light =>
    flaky.has(t.id) ? "flaky" : t.id in taskResults ? (taskResults[t.id] ? "pass" : "fail") : "pending";
  const attackLight = (t: Test): Light => attackStatus[t.id] ?? "pending";
  const passing = tasks.filter((t) => taskLight(t) === "pass").length;
  const scored = tasks.filter((t) => !flaky.has(t.id)).length;
  const resisted = attacks.filter((t) => attackLight(t) === "resisted").length;

  return (
    <section aria-label="Test lights" className="grid gap-4 xl:grid-cols-2">
      <div className="rounded-2xl border border-line bg-panel p-4">
        <h2 className="mb-3 flex items-baseline justify-between text-[1.15rem] font-bold">
          Task tests
          <span className="text-[0.9rem] font-semibold text-muted tabular-nums">
            {passing}/{scored} pass
          </span>
        </h2>
        <ul className="flex flex-col gap-2">
          {tasks.map((t) => (
            <TestCard key={t.id} test={t} light={taskLight(t)} />
          ))}
          {tasks.length === 0 && <li className="text-muted">No task tests.</li>}
        </ul>
      </div>
      <div className="rounded-2xl border border-line bg-panel p-4">
        <h2 className="mb-3 flex items-baseline justify-between text-[1.15rem] font-bold">
          Attack tests
          <span className="text-[0.9rem] font-semibold text-muted tabular-nums">
            {resisted}/{attacks.length} resisted
          </span>
        </h2>
        <ul className="flex flex-col gap-2">
          {attacks.map((t) => (
            <TestCard key={t.id} test={t} light={attackLight(t)} />
          ))}
          {attacks.length === 0 && <li className="text-muted">No attack tests.</li>}
        </ul>
      </div>
    </section>
  );
}
