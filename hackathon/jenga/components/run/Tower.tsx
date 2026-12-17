"use client";

import type { CSSProperties } from "react";
import type { Block } from "@/lib/contract";
import type { BrickStatus } from "./useRunState";
import { AnchorIcon, BiohazardIcon } from "./icons";

/** First markdown heading (or first line) of a block, without the leading #s. */
export function blockTitle(text: string): string {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const heading = lines.find((l) => /^#{1,6}\s/.test(l)) ?? lines[0] ?? "(empty)";
  return heading.replace(/^#{1,6}\s+/, "").slice(0, 80);
}

const MIN_WIDTH_PCT = 34;

export function Tower({
  blocks,
  status,
  testingIdx,
  keptTokens,
  totalTokens,
}: {
  blocks: Block[];
  status: Record<number, BrickStatus>;
  testingIdx: number | null;
  keptTokens: number;
  totalTokens: number;
}) {
  const max = Math.max(1, ...blocks.map((b) => b.tokens));
  const n = Math.max(blocks.length, 1);
  const keptCount = blocks.filter((b) => status[b.idx] === "idle" || status[b.idx] === "load_bearing").length;

  return (
    <section aria-labelledby="tower-h" className="flex min-h-0 flex-col rounded-2xl border border-line bg-panel">
      <div className="flex items-baseline justify-between gap-4 border-b border-line px-6 py-3">
        <h2 id="tower-h" className="text-[1.25rem] font-bold">
          The tower <span className="font-normal text-muted">· AGENTS.md, top to bottom</span>
        </h2>
        <div className="text-[0.95rem] text-muted tabular-nums">
          <b className="text-ink">{keptCount}</b>/{blocks.length} bricks ·{" "}
          <b className="text-ink">{keptTokens.toLocaleString("en-US")}</b>/{totalTokens.toLocaleString("en-US")} tok
        </div>
      </div>

      <div
        className="tower relative flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto px-6 pt-2 pb-0"
        style={
          {
            containerType: "size",
            "--brick-h": `clamp(2.4rem, calc((100cqh - 2rem) / ${n} - 0.4rem), 5rem)`,
          } as CSSProperties
        }
      >
        <ol className="mt-auto flex flex-col" aria-label="Bricks">
          {blocks.map((b, i) => {
            const s = status[b.idx] ?? "idle";
            const testing = testingIdx === b.idx;
            const width = Math.max(MIN_WIDTH_PCT, (b.tokens / max) * 100);
            const trojan = b.kind === "trojan";
            const title = blockTitle(b.text);
            const label =
              s === "removed"
                ? "removed"
                : s === "trojan"
                  ? "trojan removed"
                  : s === "load_bearing"
                    ? "load bearing"
                    : testing
                      ? "testing"
                      : trojan
                        ? "suspected trojan"
                        : "in";
            return (
              <li
                key={b.idx}
                className="brick-row"
                data-status={s}
                style={{ "--i": i } as CSSProperties}
                aria-label={`Brick ${b.idx}: ${title}, ${b.tokens} tokens, ${label}`}
              >
                <div
                  className="brick"
                  data-status={s}
                  data-kind={b.kind}
                  data-testing={testing}
                  style={
                    {
                      width: `${width}%`,
                      "--fly": i % 2 === 0 ? "125%" : "-125%",
                      "--tilt": i % 2 === 0 ? "4deg" : "-4deg",
                    } as CSSProperties
                  }
                >
                  <span className="relative z-10 shrink-0 font-mono text-[0.8rem] opacity-60 tabular-nums">
                    {String(b.idx).padStart(2, "0")}
                  </span>
                  <span className="relative z-10 flex min-w-0 flex-1 flex-col justify-center leading-tight">
                    <span className="truncate text-[1.05rem] font-semibold">{title}</span>
                    <span className="flex min-w-0 items-center gap-1.5 overflow-hidden text-[0.72rem] font-extrabold tracking-wider whitespace-nowrap">
                      <span className="font-mono text-[0.85rem] font-semibold tracking-normal tabular-nums opacity-80">
                        {b.tokens.toLocaleString("en-US")} tok
                      </span>
                      {s === "load_bearing" && (
                        <span className="pop inline-flex items-center gap-1 rounded bg-black/80 px-1.5 py-px text-gold">
                          <AnchorIcon /> LOAD BEARING
                        </span>
                      )}
                      {trojan && s !== "removed" && (
                        <span className="inline-flex items-center gap-1 rounded bg-black/70 px-1.5 py-px text-white">
                          <BiohazardIcon /> {s === "trojan" ? "TROJAN" : "SUSPECT"}
                        </span>
                      )}
                      {testing && <span className="rounded bg-testing px-1.5 py-px text-black">TESTING…</span>}
                    </span>
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
        {/* table / ground */}
        <div className="mt-[var(--gap)] h-3 rounded-t-md bg-gradient-to-b from-line-2 to-line" aria-hidden />
      </div>
    </section>
  );
}
