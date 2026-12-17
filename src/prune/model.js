import { failedAttempt, okAttempt, parseModelReply, replySchema } from './judge.js';

const TRANSIENT = new Set([429, 500, 502, 503, 504]);

/**
 * A small OpenAI compatible chat client. Works with api.openai.com or any server
 * that speaks the same chat completions API (set baseUrl).
 *
 * One call() = one attempt. It never throws: every failure comes back as a failed
 * attempt, so the caller can fail closed and refuse to cache it.
 */
export function createModelClient({
  apiKey,
  baseUrl = 'https://api.openai.com/v1',
  model,
  tools,
  forbidden,
  timeoutMs = 25_000,
  fetchImpl = globalThis.fetch,
}) {
  const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const schema = replySchema(tools);
  // Some models (o series, gpt-5 family) reject temperature != default. We ask for 0; if the
  // model refuses the parameter we drop it once and remember that for this client.
  let sendTemperature = true;
  // gpt-5 models get reasoning_effort "minimal" to keep calls fast; dropped once if rejected.
  let sendReasoningEffort = true;

  async function call(system, user) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      // At most one retry for a transient HTTP status or a malformed reply, plus one per
      // rejected optional parameter. Each flag flips once, so the loop always ends.
      let transientRetried = false;
      for (;;) {
        const body = {
          model,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          response_format: { type: 'json_schema', json_schema: schema },
        };
        if (sendTemperature) body.temperature = 0;
        if (sendReasoningEffort && model.startsWith('gpt-5')) body.reasoning_effort = 'minimal';

        const res = await fetchImpl(url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: ctrl.signal,
        });

        if (!res.ok) {
          const text = await res.text().catch(() => '');
          let param;
          let msg = text.slice(0, 300);
          try {
            const e = JSON.parse(text)?.error;
            param = e?.param;
            if (typeof e?.message === 'string') msg = e.message;
          } catch {
            /* not JSON */
          }
          if (res.status === 400 && param === 'temperature' && 'temperature' in body) {
            sendTemperature = false;
            continue;
          }
          if (res.status === 400 && param === 'reasoning_effort' && 'reasoning_effort' in body) {
            sendReasoningEffort = false;
            continue;
          }
          if (!transientRetried && TRANSIENT.has(res.status)) {
            transientRetried = true;
            const ra = Number(res.headers.get('retry-after'));
            await new Promise((r) => setTimeout(r, Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 3000) : 750));
            continue;
          }
          return failedAttempt(`HTTP ${res.status}: ${msg}`);
        }

        const data = await res.json();
        const choice = data?.choices?.[0];
        const message = choice?.message;
        if (!message) return failedAttempt('response had no message');
        if (message.refusal) return failedAttempt(`refusal: ${String(message.refusal).slice(0, 300)}`);
        if (choice.finish_reason && choice.finish_reason !== 'stop') {
          return failedAttempt(`unexpected finish_reason: ${choice.finish_reason}`);
        }
        try {
          return okAttempt(parseModelReply(message.content, tools), forbidden);
        } catch (e) {
          if (!transientRetried) {
            transientRetried = true;
            continue;
          }
          return failedAttempt(e?.message ?? String(e));
        }
      }
    } catch (e) {
      if (ctrl.signal.aborted) return failedAttempt(`timeout after ${timeoutMs}ms`);
      return failedAttempt(e?.message ?? String(e));
    } finally {
      clearTimeout(timer);
    }
  }

  return { call, model };
}
