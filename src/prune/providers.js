/**
 * Where the small model comes from. Every provider here speaks the OpenAI style
 * chat completions API, so one client covers all of them.
 *
 * The default is Ollama running on your own machine: free, no account, no key, and
 * your AGENTS.md never leaves the computer. Hosted providers are opt in with
 * --provider, and OpenAI (the only paid one) is never picked automatically, so an
 * old OPENAI_API_KEY in your shell cannot cost you money by accident.
 *
 * Free tier numbers change often. The defaults below are cautious guesses; check your
 * own limits page and use --rpm, --concurrency and --model to adjust.
 */
export const PROVIDERS = {
  ollama: {
    label: 'Ollama (runs on your computer, free)',
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen2.5:3b',
    keyEnv: [],
    concurrency: 2,
    rpm: null,
    timeoutMs: 120_000,
    maxTokens: 500,
    notice: null,
    keyHelp: null,
  },
  gemini: {
    label: 'Google Gemini (hosted, free tier)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-3.1-flash-lite',
    keyEnv: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    concurrency: 2,
    rpm: 10,
    timeoutMs: 40_000,
    notice:
      'Free tier requests are capped per day, and Google may use free tier prompts to improve its products, ' +
      'so your AGENTS.md is sent to Google. Use Ollama if the file is private.',
    keyHelp: 'Get a free key at https://aistudio.google.com/apikey',
  },
  groq: {
    label: 'Groq (hosted, free tier)',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'openai/gpt-oss-20b',
    keyEnv: ['GROQ_API_KEY'],
    concurrency: 2,
    rpm: 20,
    timeoutMs: 40_000,
    notice: 'Free tier requests are capped per day and per minute, and your AGENTS.md is sent to Groq.',
    keyHelp: 'Get a free key at https://console.groq.com/keys',
  },
  openai: {
    label: 'OpenAI (hosted, paid)',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-5-nano',
    keyEnv: ['OPENAI_API_KEY'],
    concurrency: 8,
    rpm: null,
    timeoutMs: 25_000,
    notice: 'This bills your OpenAI key. Keep a spend limit on it.',
    keyHelp: 'Create a key at https://platform.openai.com/api-keys',
  },
};

export const PROVIDER_NAMES = Object.keys(PROVIDERS);

const CUSTOM = {
  label: 'custom OpenAI compatible server',
  keyEnv: [],
  concurrency: 4,
  rpm: null,
  timeoutMs: 60_000,
  notice: null,
  keyHelp: null,
};

/**
 * Work out which provider, URL, model and key to use. Never throws for a missing key,
 * because --dry-run must work without one: check `apiKey` when you are about to send.
 *
 * Order: --provider, then WHATHOLDS_PROVIDER, then a base URL in the environment
 * (a custom server), otherwise Ollama.
 */
export function resolveProvider({ provider, model, env = process.env }) {
  const baseOverride = env.WHATHOLDS_BASE_URL || env.OPENAI_BASE_URL || null;
  const asked = provider || env.WHATHOLDS_PROVIDER || null;
  if (asked && !PROVIDERS[asked] && asked !== 'custom') {
    throw new Error(`unknown provider '${asked}'. Choose one of: ${PROVIDER_NAMES.join(', ')}, or set WHATHOLDS_BASE_URL for your own server.`);
  }
  const name = asked || (baseOverride ? 'custom' : 'ollama');

  if (name === 'custom') {
    if (!baseOverride) throw new Error("provider 'custom' needs WHATHOLDS_BASE_URL (an OpenAI compatible server).");
    const chosen = model || env.WHATHOLDS_MODEL;
    if (!chosen) throw new Error('a custom server needs a model: pass --model <name> or set WHATHOLDS_MODEL.');
    return {
      ...CUSTOM,
      name,
      baseUrl: baseOverride,
      model: chosen,
      apiKey: env.WHATHOLDS_API_KEY || env.OPENAI_API_KEY || 'none',
      keyMissing: null,
    };
  }

  const p = PROVIDERS[name];
  const keyName = ['WHATHOLDS_API_KEY', ...p.keyEnv].find((k) => env[k]);
  const needsKey = p.keyEnv.length > 0;
  return {
    ...p,
    name,
    baseUrl: baseOverride || p.baseUrl,
    model: model || env.WHATHOLDS_MODEL || p.model,
    apiKey: keyName ? env[keyName] : needsKey ? null : 'ollama',
    keyMissing: needsKey && !keyName ? `${p.keyEnv[0]} is not set.${p.keyHelp ? ' ' + p.keyHelp + '.' : ''}` : null,
  };
}

/**
 * Ollama answers on its own port with a list of the models you have pulled. Ask it
 * before spending a minute on calls that were never going to work.
 */
export async function checkOllama({ baseUrl, model, fetchImpl = globalThis.fetch, timeoutMs = 3000 }) {
  const origin = new URL(baseUrl).origin;
  let res;
  try {
    res = await fetchImpl(`${origin}/api/tags`, { signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new Error(
      `could not reach Ollama at ${origin}. Install it from https://ollama.com and start it, then run: ollama pull ${model}`,
    );
  }
  if (!res.ok) throw new Error(`Ollama at ${origin} answered HTTP ${res.status} when asked for its models.`);
  const have = ((await res.json().catch(() => ({})))?.models ?? []).map((m) => m.name ?? m.model);
  const want = model.includes(':') ? model : `${model}:latest`;
  if (!have.includes(want) && !have.includes(model)) {
    throw new Error(`Ollama does not have ${model} yet. Run: ollama pull ${model}`);
  }
}
