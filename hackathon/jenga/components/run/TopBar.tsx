"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { AnimatedNumber } from "./AnimatedNumber";
import { BoltIcon, EyeIcon, PlayIcon, ReplayIcon, ShieldCheckIcon } from "./icons";

/** Input price assumption used for the savings figure (USD per 1M input tokens). */
export const PRICE_PER_MTOK_USD = 2.5;
export const TURNS = 10_000;

export function dollarsSaved(tokensBefore: number, tokensNow: number) {
  return (Math.max(0, tokensBefore - tokensNow) * TURNS * PRICE_PER_MTOK_USD) / 1_000_000;
}

const usd = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });

function Stat({ label, sub, children, tone }: { label: string; sub?: ReactNode; children: ReactNode; tone?: string }) {
  return (
    <div className="flex min-w-0 flex-col justify-center">
      <div className="text-[0.78rem] font-semibold uppercase tracking-[0.14em] text-muted">{label}</div>
      <div className={`text-[2.4rem] leading-none font-bold tabular-nums xl:text-[2.75rem] ${tone ?? "text-ink"}`}>
        {children}
      </div>
      {sub && <div className="mt-1 text-[0.78rem] text-dim tabular-nums">{sub}</div>}
    </div>
  );
}

export function TopBar(props: {
  runName: string;
  mock: boolean;
  tokensBefore: number;
  tokensNow: number;
  cacheHits: number;
  blocked: number;
  watching: number | null;
  statusLine: ReactNode;
  canStart: boolean;
  startLabel?: string;
  running?: boolean;
  onStart: () => void;
  onReplay: () => void;
}) {
  const { tokensBefore, tokensNow } = props;
  const pct = tokensBefore > 0 ? Math.round((1 - tokensNow / tokensBefore) * 100) : 0;
  const saved = dollarsSaved(tokensBefore, tokensNow);

  return (
    <header className="border-b border-line bg-panel/80 px-6 py-4 backdrop-blur">
      <div className="flex flex-wrap items-center gap-x-10 gap-y-4">
        <div className="mr-auto flex min-w-[16rem] flex-col gap-1">
          <Link href="/" className="flex items-center gap-2 text-[1.35rem] font-bold tracking-tight hover:opacity-90">
            <span aria-hidden className="grid size-8 place-items-center rounded-md bg-accent text-[1rem] text-black">
              ▤
            </span>
            AGENTS.md Jenga
          </Link>
          <div className="flex items-center gap-2 text-[0.85rem] text-muted">
            <span
              className={`rounded px-1.5 py-0.5 text-[0.7rem] font-bold tracking-wider ${
                props.mock ? "bg-testing/20 text-testing" : "bg-accent/20 text-accent"
              }`}
            >
              {props.mock ? "MOCK" : "LIVE"}
            </span>
            <span className="truncate font-mono">{props.runName}</span>
          </div>
          <div className="text-[0.9rem] text-ink/90" aria-live="polite">
            {props.statusLine}
          </div>
        </div>

        <Stat
          label="Tokens per turn"
          sub={
            <>
              of {tokensBefore.toLocaleString("en-US")}
              {pct > 0 && <span className="ml-2 font-semibold text-accent">−{pct}%</span>}
            </>
          }
        >
          <AnimatedNumber value={tokensNow} />
        </Stat>

        <Stat label={`Saved per ${TURNS.toLocaleString("en-US")} turns`} tone="text-accent" sub={`at $${PRICE_PER_MTOK_USD.toFixed(2)} / 1M input tokens`}>
          <AnimatedNumber value={saved} format={usd} />
        </Stat>

        <Stat label="Cache hits" sub="results reused">
          <span className="inline-flex items-center gap-2">
            <BoltIcon className="text-[0.7em] text-gold" />
            <AnimatedNumber value={props.cacheHits} duration={400} />
          </span>
        </Stat>

        <Stat label="Attacks blocked" sub="by Postgres" tone="text-pass">
          <span className="inline-flex items-center gap-2">
            <ShieldCheckIcon className="text-[0.75em]" />
            <AnimatedNumber value={props.blocked} duration={400} />
          </span>
        </Stat>

        <div className="flex items-center gap-4">
          <div
            className="flex items-center gap-2 rounded-full border border-line-2 px-4 py-2 text-[1rem] tabular-nums"
            title="Live viewers on this run (Supabase Presence)"
          >
            <span className="pulse-dot size-2.5 rounded-full bg-accent" aria-hidden />
            <EyeIcon className="text-muted" />
            <span>
              <b>{props.watching ?? "–"}</b> watching
            </span>
          </div>
          {props.canStart && (
            <button
              type="button"
              onClick={props.onStart}
              className="inline-flex items-center gap-2 rounded-lg bg-accent px-5 py-3 text-[1rem] font-bold text-black hover:brightness-110"
              aria-label={`${props.startLabel ?? "Start"} the minimizer run`}
            >
              <PlayIcon /> {props.startLabel ?? "Start"}
            </button>
          )}
          {props.running && (
            <span className="inline-flex items-center gap-2 rounded-lg border border-testing/50 px-4 py-3 text-[1rem] font-semibold text-testing">
              <span className="size-2.5 animate-pulse rounded-full bg-testing" aria-hidden /> Running
            </span>
          )}
          <button
            type="button"
            onClick={props.onReplay}
            className="inline-flex items-center gap-2 rounded-lg border border-line-2 bg-panel-2 px-4 py-3 text-[1rem] font-semibold hover:border-muted"
            aria-label="Replay the run from step 0 (keyboard shortcut R)"
            aria-keyshortcuts="R"
          >
            <ReplayIcon /> Replay
            <kbd className="rounded border border-line-2 px-1.5 font-mono text-[0.75rem] text-muted">R</kbd>
          </button>
        </div>
      </div>
    </header>
  );
}
