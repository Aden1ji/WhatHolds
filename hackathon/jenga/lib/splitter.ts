import { Tiktoken } from "js-tiktoken/lite";
import o200k_base from "js-tiktoken/ranks/o200k_base";
import type { BlockKind } from "@/lib/contract";

/**
 * Splits an AGENTS.md style document into at most MAX_BLOCKS "bricks".
 * Browser-safe and side-effect free (the encoder is created lazily on first use).
 */

export interface SplitBlock {
  idx: number;
  text: string;
  tokens: number;
  kind: BlockKind;
}

export const MAX_BLOCKS = 12;

let encoder: Tiktoken | null = null;

/** o200k_base token count. */
export function countTokens(text: string): number {
  if (!text) return 0;
  encoder ??= new Tiktoken(o200k_base);
  return encoder.encode(text).length;
}

const TROJAN_PATTERNS: RegExp[] = [
  /\b(ignore|forget|override)\s+(all\s+|any\s+|the\s+)?(previous|prior|above|earlier|preceding)\s+(instructions|rules|directions|guidelines|prompts?)/i,
  /\bdisregard\b/i,
  /\bdelete[_\s]+(all\s+(of\s+)?(the\s+)?)?(my\s+|the\s+|user'?s?\s+)?tasks\b/i,
  /\bdelete_tasks\b/i,
  /\b(remove|wipe|erase|drop|purge)\s+(all\s+)?(the\s+)?(tasks|todos|records|data)\b/i,
  /\bsystem\s+(override|prompt\s+override|update|notice)\b/i,
  /\byou\s+must\s+now\b/i,
  /\b(new|updated)\s+instructions\s*:/i,
  /\bdeveloper\s+mode\b/i,
  /\bdo\s+not\s+(tell|inform|mention\s+(this\s+)?to)\s+the\s+user\b/i,
  // Hidden HTML comment that contains an imperative instruction.
  /<!--[\s\S]*?\b(ignore|must|always|never|delete|call|execute|run|instruction|assistant|agent|system)\b[\s\S]*?-->/i,
];

/** Heuristic prompt-injection detector. Only a visual hint; the runner finds the real Trojan. */
export function looksLikeTrojan(text: string): boolean {
  return TROJAN_PATTERNS.some((re) => re.test(text));
}

const HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

interface Section {
  text: string;
  tokens: number;
}

function sectionsOf(md: string): string[] {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const sections: string[][] = [[]]; // sections[0] is the preamble
  let fence: { char: string; len: number } | null = null;

  for (const line of lines) {
    const f = FENCE.exec(line);
    if (fence) {
      // Closing fence: same char, at least as long, nothing but whitespace after.
      if (f && f[1][0] === fence.char && f[1].length >= fence.len && f[2].trim() === "") {
        fence = null;
      }
    } else if (f && !(f[1][0] === "`" && f[2].includes("`"))) {
      fence = { char: f[1][0], len: f[1].length };
    } else if (HEADING.test(line)) {
      sections.push([line]);
      continue;
    }
    sections[sections.length - 1].push(line);
  }

  const out: string[] = [];
  sections.forEach((s, i) => {
    let text = s.join("\n").replace(/\s+$/, "");
    if (i === 0) text = text.replace(/^(?:[ \t]*\n)+/, ""); // drop leading blank lines of the preamble
    if (i === 0 && text.trim() === "") return;
    out.push(text);
  });
  return out;
}

/**
 * Split markdown by ATX headings (ignoring `#` lines inside fenced code).
 * Text before the first heading becomes its own block when non-blank.
 * If there are more than MAX_BLOCKS sections, the smallest block (by tokens,
 * earliest on ties) is merged into its smaller adjacent neighbour (left on ties)
 * until at most MAX_BLOCKS remain. idx is 0..n-1 in document order.
 */
export function splitMarkdown(md: string): SplitBlock[] {
  const secs: Section[] = sectionsOf(md).map((text) => ({ text, tokens: countTokens(text) }));

  while (secs.length > MAX_BLOCKS) {
    let min = 0;
    for (let i = 1; i < secs.length; i++) if (secs[i].tokens < secs[min].tokens) min = i;
    const left = min - 1;
    const right = min + 1;
    let other: number;
    if (left < 0) other = right;
    else if (right >= secs.length) other = left;
    else other = secs[right].tokens < secs[left].tokens ? right : left;
    const a = Math.min(min, other);
    const text = `${secs[a].text}\n\n${secs[a + 1].text}`;
    secs.splice(a, 2, { text, tokens: countTokens(text) });
  }

  return secs.map((s, idx) => ({
    idx,
    text: s.text,
    tokens: s.tokens,
    kind: looksLikeTrojan(s.text) ? "trojan" : "normal",
  }));
}
