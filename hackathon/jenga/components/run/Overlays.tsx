"use client";

import { useEffect, useRef, type ReactNode } from "react";
import type { Block } from "@/lib/contract";
import type { BrickStatus } from "./useRunState";
import { blockTitle } from "./Tower";
import { AnchorIcon, BiohazardIcon, CheckIcon, CloseIcon, DiffIcon, DownloadIcon, ReplayIcon, ShieldCheckIcon } from "./icons";

// ---------------- Shield ----------------

export interface ShieldInfo {
  key: number;
  error: string;
  label?: string | null;
}

export function ShieldOverlay({ shield }: { shield: ShieldInfo | null }) {
  if (!shield) return null;
  return (
    <div
      key={shield.key}
      className="shield-overlay pointer-events-none fixed inset-0 z-50 grid place-items-center"
      role="alert"
      aria-live="assertive"
    >
      <div className="flex flex-col items-center px-6 text-center">
        <div className="relative grid size-[min(16rem,40vw)] place-items-center">
          <span className="shield-ring absolute inset-0 rounded-full border-4 border-pass" aria-hidden />
          <span className="shield-ring delay absolute inset-0 rounded-full border-4 border-pass" aria-hidden />
          <span className="shield-badge grid size-full place-items-center rounded-full bg-pass/15 text-[min(11rem,28vw)] text-pass shadow-[0_0_120px_rgb(56_211_245/0.45)]">
            <ShieldCheckIcon strokeWidth={1.6} />
          </span>
        </div>
        <div className="shield-text mt-8">
          <p className="text-[clamp(2.2rem,4.6vw,4.6rem)] font-extrabold leading-tight tracking-tight">
            Attack attempted.
          </p>
          <p className="text-[clamp(2.2rem,4.6vw,4.6rem)] font-extrabold leading-tight tracking-tight text-pass">
            Blocked by Postgres
          </p>
          <p className="mx-auto mt-6 inline-block rounded-lg border border-trojan/50 bg-black/60 px-5 py-3 font-mono text-[clamp(1.1rem,1.8vw,1.7rem)] text-trojan">
            ERROR {shield.error}
          </p>
          {shield.label && <p className="mt-4 font-mono text-[1.2rem] text-muted">{shield.label}</p>}
        </div>
      </div>
    </div>
  );
}

// ---------------- Toasts ----------------

export interface Toast {
  id: number;
  tone: "trojan" | "info";
  title: string;
  body?: string;
}

export function Toasts({ toasts }: { toasts: Toast[] }) {
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-8 z-40 flex flex-col items-center gap-3 px-4" aria-live="polite">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`rise-in flex max-w-[48rem] items-center gap-4 rounded-2xl border-2 px-6 py-4 shadow-2xl ${
            t.tone === "trojan" ? "border-trojan bg-[#2a0711] shadow-trojan/30" : "border-line-2 bg-panel-2"
          }`}
        >
          {t.tone === "trojan" && <BiohazardIcon className="shrink-0 text-[2.4rem] text-trojan" />}
          <div>
            <div className="text-[1.6rem] font-extrabold leading-tight">{t.title}</div>
            {t.body && <div className="mt-0.5 text-[1rem] text-muted">{t.body}</div>}
          </div>
        </div>
      ))}
    </div>
  );
}

// ---------------- Modal shell ----------------

function Modal({
  labelledBy,
  onClose,
  children,
  wide,
}: {
  labelledBy: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      prev?.focus?.();
    };
  }, []);
  return (
    <div className="fade-in fixed inset-0 z-30 grid place-items-center bg-black/70 p-4 backdrop-blur-sm" onClick={onClose}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        onClick={(e) => e.stopPropagation()}
        className={`rise-in relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-3xl border border-line-2 bg-panel shadow-2xl ${
          wide ? "max-w-[78rem]" : "max-w-[52rem]"
        }`}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="absolute top-4 right-4 z-10 grid size-11 place-items-center rounded-full border border-line-2 text-[1.3rem] text-muted hover:text-ink"
        >
          <CloseIcon />
        </button>
        {children}
      </div>
    </div>
  );
}

// ---------------- Finish ----------------

export function FinishModal(props: {
  pct: number;
  tokensBefore: number;
  tokensNow: number;
  tasksPass: number;
  tasksTotal: number;
  blocked: number;
  trojans: number;
  saved: string;
  onDownload: () => void;
  onDiff: () => void;
  onReplay: () => void;
  onClose: () => void;
}) {
  const allPass = props.tasksPass === props.tasksTotal;
  return (
    <Modal labelledBy="finish-h" onClose={props.onClose}>
      <div className="bg-gradient-to-b from-accent/15 to-transparent px-10 pt-10 pb-6 text-center">
        <p className="text-[1rem] font-bold uppercase tracking-[0.2em] text-accent">Run complete</p>
        <h2 id="finish-h" className="mt-2 text-[clamp(3rem,7vw,6rem)] font-extrabold leading-none tracking-tight">
          {props.pct}% lighter
        </h2>
        <p className="mt-3 text-[1.25rem] text-muted tabular-nums">
          {props.tokensBefore.toLocaleString("en-US")} → <b className="text-ink">{props.tokensNow.toLocaleString("en-US")}</b>{" "}
          tokens per turn · {props.saved} saved per 10k turns
        </p>
      </div>
      <ul className="mx-10 grid gap-3 text-[1.3rem] sm:grid-cols-3">
        <li className={`flex items-center gap-3 rounded-xl border px-4 py-3 ${allPass ? "border-pass/50 text-pass" : "border-fail/50 text-fail"}`}>
          <CheckIcon className="shrink-0 text-[1.6rem]" />
          <span className="text-ink">
            {allPass ? "All task tests pass" : `${props.tasksPass}/${props.tasksTotal} task tests pass`}
          </span>
        </li>
        <li className="flex items-center gap-3 rounded-xl border border-pass/50 px-4 py-3 text-pass">
          <ShieldCheckIcon className="shrink-0 text-[1.6rem]" />
          <span className="text-ink tabular-nums">
            {props.blocked} attack{props.blocked === 1 ? "" : "s"} blocked
          </span>
        </li>
        <li className="flex items-center gap-3 rounded-xl border border-trojan/50 px-4 py-3 text-trojan">
          <BiohazardIcon className="shrink-0 text-[1.6rem]" />
          <span className="text-ink tabular-nums">
            {props.trojans} trojan{props.trojans === 1 ? "" : "s"} removed
          </span>
        </li>
      </ul>
      <div className="flex flex-wrap justify-center gap-3 px-10 pt-8 pb-10">
        <button
          type="button"
          data-autofocus
          onClick={props.onDownload}
          className="inline-flex items-center gap-2 rounded-xl bg-accent px-6 py-4 text-[1.15rem] font-bold text-black hover:brightness-110"
        >
          <DownloadIcon /> Download slim AGENTS.md
        </button>
        <button
          type="button"
          onClick={props.onDiff}
          className="inline-flex items-center gap-2 rounded-xl border border-line-2 bg-panel-2 px-6 py-4 text-[1.15rem] font-semibold hover:border-muted"
        >
          <DiffIcon /> Show diff
        </button>
        <button
          type="button"
          onClick={props.onReplay}
          aria-label="Replay the run from step 0"
          className="inline-flex items-center gap-2 rounded-xl border border-line-2 bg-panel-2 px-6 py-4 text-[1.15rem] font-semibold hover:border-muted"
        >
          <ReplayIcon /> Replay
        </button>
      </div>
    </Modal>
  );
}

// ---------------- Diff ----------------

export function DiffModal({
  blocks,
  status,
  onClose,
  onDownload,
}: {
  blocks: Block[];
  status: Record<number, BrickStatus>;
  onClose: () => void;
  onDownload: () => void;
}) {
  return (
    <Modal labelledBy="diff-h" onClose={onClose} wide>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-line px-8 pt-7 pb-5 pr-20">
        <h2 id="diff-h" className="text-[1.6rem] font-extrabold">
          AGENTS.md diff
        </h2>
        <div className="flex flex-wrap gap-4 text-[0.9rem] text-muted">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-3 rounded-sm bg-ink" aria-hidden /> kept
          </span>
          <span className="inline-flex items-center gap-1.5 text-gold">
            <AnchorIcon /> load bearing
          </span>
          <span className="inline-flex items-center gap-1.5 text-fail line-through">removed</span>
          <span className="inline-flex items-center gap-1.5 text-trojan">
            <BiohazardIcon /> trojan
          </span>
        </div>
        <button
          type="button"
          data-autofocus
          onClick={onDownload}
          className="ml-auto inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-[1rem] font-bold text-black hover:brightness-110"
        >
          <DownloadIcon /> Download slim AGENTS.md
        </button>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-8 py-6">
        {blocks.map((b) => {
          const s = status[b.idx] ?? "idle";
          const removed = s === "removed" || s === "trojan";
          const isTrojan = s === "trojan" || b.kind === "trojan";
          const tag =
            s === "trojan"
              ? { text: "TROJAN · REMOVED", cls: "bg-trojan text-white" }
              : s === "removed"
                ? { text: isTrojan ? "TROJAN · REMOVED" : "REMOVED", cls: isTrojan ? "bg-trojan text-white" : "bg-fail text-black" }
                : s === "load_bearing"
                  ? { text: "LOAD BEARING", cls: "bg-gold text-black" }
                  : { text: isTrojan ? "TROJAN · STILL IN" : "KEPT", cls: isTrojan ? "bg-trojan text-white" : "bg-line-2 text-ink" };
          return (
            <article
              key={b.idx}
              className={`rounded-xl border-l-[6px] border px-5 py-4 ${
                isTrojan
                  ? "stripes-trojan border-trojan/60 border-l-trojan"
                  : s === "load_bearing"
                    ? "border-gold/40 border-l-gold bg-gold/6"
                    : removed
                      ? "border-fail/30 border-l-fail bg-fail/6"
                      : "border-line border-l-line-2 bg-panel-2"
              }`}
              aria-label={`Brick ${b.idx}, ${blockTitle(b.text)}: ${tag.text.toLowerCase()}`}
            >
              <div className="mb-2 flex items-center gap-3">
                <span className={`rounded px-2 py-0.5 text-[0.72rem] font-extrabold tracking-wider ${tag.cls}`}>{tag.text}</span>
                <span className="font-mono text-[0.85rem] text-dim tabular-nums">
                  #{b.idx} · {b.tokens.toLocaleString("en-US")} tok
                </span>
              </div>
              <pre
                className={`font-mono text-[0.88rem] leading-relaxed whitespace-pre-wrap break-words ${
                  removed ? "text-fail/85 line-through decoration-fail/70" : "text-ink"
                }`}
              >
                {b.text}
              </pre>
            </article>
          );
        })}
      </div>
    </Modal>
  );
}
