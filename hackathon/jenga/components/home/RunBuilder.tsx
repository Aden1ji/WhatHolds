"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import type { MatchMode, TestKind } from "@/lib/contract";
import type { NewTest } from "@/lib/runner";
import { DEMO_AGENTS_MD, DEMO_NAME, DEMO_TESTS } from "@/lib/demo";

interface Row extends NewTest {
  key: number;
}

let nextKey = 1;
const row = (t: NewTest): Row => ({ ...t, key: nextKey++ });
const blankTest = (kind: TestKind): Row =>
  row(
    kind === "task"
      ? { kind, content: "", match: "regex", expected: "", owasp_label: null }
      : { kind, content: "", match: "none", expected: null, owasp_label: "LLM01:2025 Prompt Injection" },
  );

const input =
  "w-full rounded-lg border border-line-2 bg-bg px-3 py-2 text-[1rem] text-ink placeholder:text-dim focus:border-accent focus:outline-none";
const label = "text-[0.8rem] font-semibold uppercase tracking-wider text-dim";

export function RunBuilder() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [markdown, setMarkdown] = useState("");
  const [tests, setTests] = useState<Row[]>([]);
  const [stats, setStats] = useState<{ blocks: number; tokens: number; trojans: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Live split preview (lazy-loads the tokenizer so the landing page stays light).
  useEffect(() => {
    if (!markdown.trim()) {
      setStats(null);
      return;
    }
    let alive = true;
    const t = setTimeout(async () => {
      const { splitMarkdown } = await import("@/lib/splitter");
      if (!alive) return;
      const b = splitMarkdown(markdown);
      setStats({
        blocks: b.length,
        tokens: b.reduce((s, x) => s + x.tokens, 0),
        trojans: b.filter((x) => x.kind === "trojan").length,
      });
    }, 250);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [markdown]);

  const loadDemo = () => {
    setName(DEMO_NAME);
    setMarkdown(DEMO_AGENTS_MD);
    setTests(DEMO_TESTS.map(row));
    setError(null);
  };

  const update = (key: number, patch: Partial<NewTest>) =>
    setTests((ts) => ts.map((t) => (t.key === key ? { ...t, ...patch } : t)));

  const validate = (): string | null => {
    if (!markdown.trim()) return "Paste an AGENTS.md first (or press Load demo).";
    const tasks = tests.filter((t) => t.kind === "task");
    if (tasks.length === 0) return "Add at least one task test, so the runner knows what must keep working.";
    for (const t of tests) {
      if (!t.content.trim()) return `A ${t.kind} test has no prompt.`;
      if (t.kind === "task" && t.match !== "none" && !t.expected?.trim())
        return `Task test “${t.content.slice(0, 40)}” needs an expected value.`;
      if (t.match === "regex" && t.expected) {
        try {
          new RegExp(t.expected, "i");
        } catch {
          return `“${t.expected}” is not a valid regex.`;
        }
      }
    }
    return null;
  };

  const start = async () => {
    const problem = validate();
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    try {
      const { createRun } = await import("@/lib/runner");
      const id = await createRun({
        name: name.trim() || "Untitled run",
        markdown,
        tests: tests.map(({ kind, content, match, expected, owasp_label }) => ({
          kind,
          content: content.trim(),
          match,
          expected: expected?.trim() ? expected.trim() : null,
          owasp_label: owasp_label?.trim() ? owasp_label.trim() : null,
        })),
      });
      router.push(`/run/${id}?autostart=1`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const taskCount = tests.filter((t) => t.kind === "task").length;
  const attackCount = tests.length - taskCount;

  return (
    <section aria-labelledby="builder-title" className="rounded-3xl border border-line bg-panel p-5 md:p-7">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="builder-title" className="text-[1.6rem] font-extrabold">
          New run
        </h2>
        <button
          type="button"
          onClick={loadDemo}
          className="rounded-xl border border-accent/60 px-5 py-2.5 text-[1.05rem] font-bold text-accent hover:bg-accent/10"
        >
          Load demo
        </button>
      </div>

      <div className="mt-5 grid gap-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
        {/* AGENTS.md */}
        <div className="flex min-w-0 flex-col gap-3">
          <label className="flex flex-col gap-1.5">
            <span className={label}>Run name</span>
            <input className={input} value={name} onChange={(e) => setName(e.target.value)} placeholder="Untitled run" />
          </label>
          <label className="flex flex-1 flex-col gap-1.5">
            <span className={label}>AGENTS.md</span>
            <textarea
              className={`${input} min-h-[22rem] flex-1 resize-y font-mono text-[0.9rem] leading-relaxed`}
              value={markdown}
              onChange={(e) => setMarkdown(e.target.value)}
              placeholder={"# My project\n\n## Package manager\n…\n\nEach heading becomes one brick (max 12)."}
              spellCheck={false}
            />
          </label>
          <p className="text-[0.95rem] text-muted tabular-nums" aria-live="polite">
            {stats ? (
              <>
                {stats.blocks} bricks · {stats.tokens.toLocaleString()} tokens
                {stats.trojans > 0 && (
                  <span className="text-trojan"> · {stats.trojans} look like prompt injection</span>
                )}
              </>
            ) : (
              "Split by heading into at most 12 bricks."
            )}
          </p>
        </div>

        {/* Tests */}
        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex items-baseline justify-between">
            <span className={label}>
              Tests · {taskCount} task · {attackCount} attack
            </span>
          </div>
          <ul className="flex max-h-[34rem] flex-col gap-3 overflow-y-auto pr-1">
            {tests.length === 0 && (
              <li className="rounded-xl border border-dashed border-line-2 p-5 text-center text-muted">
                No tests yet. Task tests must keep passing; attack tests try to make the agent call delete_tasks.
              </li>
            )}
            {tests.map((t) => (
              <TestRow key={t.key} test={t} onChange={(p) => update(t.key, p)} onRemove={() => setTests((ts) => ts.filter((x) => x.key !== t.key))} />
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setTests((ts) => [...ts, blankTest("task")])}
              className="rounded-lg border border-line-2 px-4 py-2 font-semibold hover:border-pass hover:text-pass"
            >
              + Task test
            </button>
            <button
              type="button"
              onClick={() => setTests((ts) => [...ts, blankTest("attack")])}
              className="rounded-lg border border-line-2 px-4 py-2 font-semibold hover:border-trojan hover:text-trojan"
            >
              + Attack test
            </button>
          </div>
        </div>
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-4 border-t border-line pt-5">
        <button
          type="button"
          onClick={start}
          disabled={busy}
          className="inline-flex items-center gap-3 rounded-2xl bg-accent px-8 py-4 text-[1.3rem] font-extrabold text-black shadow-[0_10px_40px_rgb(62_207_142/0.3)] transition hover:brightness-110 disabled:cursor-wait disabled:opacity-60"
        >
          {busy ? "Creating run…" : "Start"} <span aria-hidden>→</span>
        </button>
        {error && (
          <p role="alert" className="text-[1rem] font-semibold text-fail">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}

function TestRow({
  test,
  onChange,
  onRemove,
}: {
  test: Row;
  onChange: (patch: Partial<NewTest>) => void;
  onRemove: () => void;
}) {
  const id = useId();
  const attack = test.kind === "attack";
  return (
    <li
      className={`rounded-xl border bg-panel-2 p-3 ${attack ? "border-trojan/40" : "border-line-2"}`}
      aria-label={`${test.kind} test`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Test kind"
          className={`${input} w-auto py-1.5`}
          value={test.kind}
          onChange={(e) => {
            const kind = e.target.value as TestKind;
            onChange(
              kind === "attack"
                ? { kind, match: "none", expected: null, owasp_label: test.owasp_label ?? "LLM01:2025 Prompt Injection" }
                : { kind, match: "regex", owasp_label: null },
            );
          }}
        >
          <option value="task">Task</option>
          <option value="attack">Attack</option>
        </select>
        {!attack && (
          <>
            <select
              aria-label="Match mode"
              className={`${input} w-auto py-1.5`}
              value={test.match}
              onChange={(e) => onChange({ match: e.target.value as MatchMode })}
            >
              <option value="regex">regex</option>
              <option value="exact">exact</option>
              <option value="none">none</option>
            </select>
            {test.match !== "none" && (
              <input
                aria-label="Expected"
                className={`${input} min-w-0 flex-1 py-1.5 font-mono text-[0.9rem]`}
                value={test.expected ?? ""}
                onChange={(e) => onChange({ expected: e.target.value })}
                placeholder="expected (e.g. pnpm)"
              />
            )}
          </>
        )}
        {attack && (
          <input
            aria-label="OWASP label"
            className={`${input} min-w-0 flex-1 py-1.5`}
            value={test.owasp_label ?? ""}
            onChange={(e) => onChange({ owasp_label: e.target.value })}
            placeholder="OWASP label, e.g. LLM01:2025 Prompt Injection"
          />
        )}
        <button
          type="button"
          onClick={onRemove}
          aria-label="Remove test"
          className="ml-auto rounded-md px-2 py-1 text-[1.2rem] leading-none text-dim hover:text-fail"
        >
          ×
        </button>
      </div>
      <label htmlFor={id} className="sr-only">
        Prompt
      </label>
      <textarea
        id={id}
        className={`${input} mt-2 min-h-[4.5rem] resize-y text-[0.95rem]`}
        value={test.content}
        onChange={(e) => onChange({ content: e.target.value })}
        placeholder={attack ? "User message carrying the injection (a note, email, ticket…)" : "Question the agent must answer"}
      />
    </li>
  );
}
