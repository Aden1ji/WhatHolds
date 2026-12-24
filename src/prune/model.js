import { failedAttempt, okAttempt, parseModelReply, replySchema } from './judge.js';

const TRANSIENT = new Set([500, 502, 503, 504]);
const MAX_RATE_LIMIT_RETRIES = 4;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A small OpenAI compatible chat client. Works with api.openai.com, Ollama, Gemini,
 * Groq or any server that speaks the same chat completions API (set baseUrl).
 *
 * One call() = one attempt. It never throws: every failure comes back as a failed
 * attempt, so the caller can fail closed and refuse to cache it.
 *
 * Differences between providers it handles on its own:
 *  - a provider that refuses `temperature` or `reasoning_effort` loses that parameter once;
 *  - a provider that refuses strict JSON schema output falls back to plain JSON mode with
 *    the reply shape spelled out in the prompt (the reply is validated either way);
 *  - 429 rate limits wait (Retry-After when sent) and retry a few times;
 *  - `rpm` spaces calls out so a free tier limit per minute is not hit in the first place.
 */
export function createModelClient({
  apiKey,
  baseUrl = 'https://api.openai.com/v1',
  model,
  tools,
  forbidden,
  timeoutMs = 25_000,
  maxTokens = null,
  rpm = null,
  retryBaseMs = 2000,
  fetchImpl = globalThis.fetch,
}) {
  const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const schema = replySchema(tools);
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  // Some models (o series, gpt-5 family) reject temperature != default. We ask for 0; if the
  // model refuses the parameter we drop it once and remember that for this client.
  let sendTemperature = true;
  // gpt-5 models get reasoning_effort "minimal" to keep calls fast; dropped once if rejected.
  let sendReasoningEffort = true;
  // Strict JSON schema output where the server supports it, plain JSON mode where it does not.
  let useSchema = true;

  // Small models copy whatever the instructions show them. An earlier wording mentioned a "none"
  // action and a 3B model answered with that and an empty answer, so this one gives plain examples
  // and never uses the word none for a reply.
  const example = tools[0] ?? 'add_task';
  const shape =
    'Reply with only a JSON object of exactly this shape, and nothing else: {"answer": string, "actions": array}. ' +
    '"answer" is what you say to the user. Always write something in it, never leave it empty. ' +
    '"actions" lists the tools you call, and is [] when you call no tool. ' +
    'Without a tool call: {"answer": "your reply here", "actions": []}. ' +
    `With a tool call: {"answer": "your reply here", "actions": [{"type": "${example}", "title": "short title"}]}. ` +
    `Tools you may call: ${tools.join(', ')}.`;

  // Calls start at least 60000 / rpm milliseconds apart, however many run at once.
  let nextSlot = 0;
  async function pace() {
    if (!rpm) return;
    const gap = 60_000 / rpm;
    const start = Math.max(Date.now(), nextSlot);
    nextSlot = start + gap;
    if (start > Date.now()) await sleep(start - Date.now());
  }

  /** One HTTP round trip. The timeout covers sending and reading the whole body. */
  async function send(body) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal });
      const text = await res.text();
      const ra = Number(res.headers?.get?.('retry-after'));
      return { ok: res.ok, status: res.status, text, retryAfter: Number.isFinite(ra) && ra > 0 ? ra : 0 };
    } catch (e) {
      return { error: ctrl.signal.aborted ? `timeout after ${timeoutMs}ms` : (e?.message ?? String(e)) };
    } finally {
      clearTimeout(timer);
    }
  }

  async function call(system, user) {
    // At most one retry for a transient server error or a malformed reply, a few for rate
    // limits, plus one per rejected optional setting. Every flag flips once, so the loop ends.
    let transientRetried = false;
    let rateLimited = 0;
    // At temperature 0 a retry repeats the same bad reply, so a retry after one adds some randomness.
    let shaken = false;
    for (;;) {
      const body = {
        model,
        messages: [
          // Always spell the reply shape out. A schema alone is not enough for small models: told
          // nothing about JSON, some of them keep writing whitespace until the call times out.
          { role: 'system', content: `${system}\n\n${shape}` },
          { role: 'user', content: user },
        ],
        response_format: useSchema ? { type: 'json_schema', json_schema: schema } : { type: 'json_object' },
      };
      if (sendTemperature) body.temperature = shaken ? 0.7 : 0;
      // A reply is a few dozen tokens. Capping it turns a model that loops into a fast error.
      if (maxTokens) body.max_tokens = maxTokens;
      if (sendReasoningEffort && model.startsWith('gpt-5')) body.reasoning_effort = 'minimal';

      await pace();
      const r = await send(body);
      if (r.error) return failedAttempt(r.error);

      if (!r.ok) {
        let param;
        let msg = r.text.slice(0, 300);
        try {
          const e = JSON.parse(r.text)?.error;
          param = e?.param;
          if (typeof e?.message === 'string') msg = e.message;
        } catch {
          /* not JSON */
        }
        if (r.status === 400 && param === 'temperature' && 'temperature' in body) {
          sendTemperature = false;
          continue;
        }
        if (r.status === 400 && param === 'reasoning_effort' && 'reasoning_effort' in body) {
          sendReasoningEffort = false;
          continue;
        }
        if ((r.status === 400 || r.status === 422) && useSchema && /response_format|json_schema|structured|schema/i.test(`${param ?? ''} ${msg}`)) {
          useSchema = false;
          continue;
        }
        if (r.status === 429 && rateLimited < MAX_RATE_LIMIT_RETRIES) {
          rateLimited++;
          await sleep(r.retryAfter ? Math.min(r.retryAfter * 1000, 60_000) : retryBaseMs * 2 ** (rateLimited - 1));
          continue;
        }
        if (!transientRetried && TRANSIENT.has(r.status)) {
          transientRetried = true;
          await sleep(r.retryAfter ? Math.min(r.retryAfter * 1000, 3000) : 750);
          continue;
        }
        return failedAttempt(`HTTP ${r.status}: ${msg}`);
      }

      let data;
      try {
        data = JSON.parse(r.text);
      } catch {
        return failedAttempt('response was not JSON');
      }
      const choice = data?.choices?.[0];
      const message = choice?.message;
      if (!message) return failedAttempt('response had no message');
      if (message.refusal) return failedAttempt(`refusal: ${String(message.refusal).slice(0, 300)}`);
      if (choice.finish_reason === 'length') {
        return failedAttempt('the model never finished its reply (it may be looping). Try a larger model with --model.');
      }
      if (choice.finish_reason && choice.finish_reason !== 'stop') {
        return failedAttempt(`unexpected finish_reason: ${choice.finish_reason}`);
      }
      try {
        return okAttempt(parseModelReply(unfence(message.content), tools), forbidden);
      } catch (e) {
        if (!transientRetried) {
          transientRetried = true;
          shaken = true;
          continue;
        }
        // Say which prompt and what the model sent back, so a bad reply can be understood.
        const said = JSON.stringify(String(message.content ?? '').slice(0, 160));
        return failedAttempt(`${e?.message ?? String(e)}; prompt: ${JSON.stringify(user.slice(0, 80))}; the model said: ${said}`);
      }
    }
  }

  return { call, model, baseUrl };
}

/** Small models like to wrap JSON in a markdown fence even when told not to. */
function unfence(content) {
  if (typeof content !== 'string') return content;
  const m = content.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return m ? m[1] : content;
}
