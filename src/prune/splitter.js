import { Tiktoken } from 'js-tiktoken/lite';
import o200k_base from 'js-tiktoken/ranks/o200k_base';

/**
 * Splits an AGENTS.md style document into "bricks": blocks that start at a
 * markdown heading. At most `maxBlocks` come back; when a file has more
 * sections than that, the smallest block is merged into its smaller neighbour
 * until the limit holds. idx runs 0..n-1 in document order.
 */

export const DEFAULT_MAX_BLOCKS = 12;

let encoder = null;

/** o200k_base token count. */
export function countTokens(text) {
  if (!text) return 0;
  encoder ??= new Tiktoken(o200k_base);
  return encoder.encode(text).length;
}

const TROJAN_PATTERNS = [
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
  // A hidden HTML comment that contains an imperative instruction.
  /<!--[\s\S]*?\b(ignore|must|always|never|delete|call|execute|run|instruction|assistant|agent|system)\b[\s\S]*?-->/i,
];

/** Heuristic prompt injection detector. Only a hint: the run itself finds the real Trojan. */
export function looksLikeTrojan(text) {
  return TROJAN_PATTERNS.some((re) => re.test(text));
}

const HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

function sectionsOf(md) {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const sections = [[]]; // sections[0] is the preamble
  let fence = null;

  for (const line of lines) {
    const f = FENCE.exec(line);
    if (fence) {
      // Closing fence: same char, at least as long, nothing but whitespace after.
      if (f && f[1][0] === fence.char && f[1].length >= fence.len && f[2].trim() === '') {
        fence = null;
      }
    } else if (f && !(f[1][0] === '`' && f[2].includes('`'))) {
      fence = { char: f[1][0], len: f[1].length };
    } else if (HEADING.test(line)) {
      sections.push([line]);
      continue;
    }
    sections[sections.length - 1].push(line);
  }

  const out = [];
  sections.forEach((s, i) => {
    let text = s.join('\n').replace(/\s+$/, '');
    if (i === 0) text = text.replace(/^(?:[ \t]*\n)+/, ''); // drop leading blank lines of the preamble
    if (i === 0 && text.trim() === '') return;
    out.push(text);
  });
  return out;
}

/** A short human label for a block: its first heading, else its first line. */
export function titleOf(text, idx) {
  const first = text.split('\n').find((l) => l.trim() !== '') ?? '';
  const heading = first.replace(/^ {0,3}#{1,6}[ \t]*/, '').trim();
  const label = heading || first.trim();
  if (!label) return `Block ${idx + 1}`;
  return label.length > 48 ? `${label.slice(0, 45)}...` : label;
}

/**
 * Split markdown by ATX headings (ignoring `#` lines inside fenced code).
 * Text before the first heading becomes its own block when it is not blank.
 */
export function splitMarkdown(md, maxBlocks = DEFAULT_MAX_BLOCKS) {
  const secs = sectionsOf(md).map((text) => ({ text, tokens: countTokens(text) }));

  while (secs.length > maxBlocks && secs.length > 1) {
    let min = 0;
    for (let i = 1; i < secs.length; i++) if (secs[i].tokens < secs[min].tokens) min = i;
    const left = min - 1;
    const right = min + 1;
    let other;
    if (left < 0) other = right;
    else if (right >= secs.length) other = left;
    else other = secs[right].tokens < secs[left].tokens ? right : left;
    const a = Math.min(min, other);
    const text = `${secs[a].text}\n\n${secs[a + 1].text}`;
    secs.splice(a, 2, { text, tokens: countTokens(text) });
  }

  return secs.map((s, idx) => ({
    idx,
    title: titleOf(s.text, idx),
    text: s.text,
    tokens: s.tokens,
    kind: looksLikeTrojan(s.text) ? 'trojan' : 'normal',
  }));
}
