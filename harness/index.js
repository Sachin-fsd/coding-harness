/**
 * My Coding Harness - JavaScript starter (Phase 0)
 * =================================================
 *
 * This file makes ONE call to an LLM and prints the answer. That's all.
 * Your job over the day is to grow it into a full coding agent.
 *
 * Run it (Node.js 18 or newer - it has fetch built in):
 *     node index.js -p "your prompt"
 *
 * Before running, set three environment variables (or put them in a .env file
 * in the folder you run from - see .env.example in the repo root):
 *     LLM_BASE_URL   e.g. https://api.groq.com/openai/v1
 *     LLM_API_KEY    your key from the provider's website
 *     LLM_MODEL      a model name from the provider, e.g. openai/gpt-oss-120b
 *
 * No npm packages are needed. (You may use the `openai` package later if you
 * prefer - but doing it by hand first teaches you what it hides.)
 *
 * This file uses CommonJS (require). If you prefer ES modules (import), rename it
 * to index.mjs and update harness.json.
 */

const fs = require("fs");
const path = require("path");

/**
 * Tiny .env loader: reads KEY=VALUE lines into process.env.
 *
 * IMPORTANT: it never overwrites a variable that is already set. The test
 * runner sets LLM_BASE_URL etc. to point at a fake server, and your .env
 * must not override that.
 */
function loadDotenv(file) {
  if (!fs.existsSync(file)) return;
  for (let line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    line = line.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const i = line.indexOf("=");
    const key = line.slice(0, i).trim();
    const value = line.slice(i + 1).trim().replace(/^["']|["']$/g, "");
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

/**
 * Read the command line into a small options object.
 *
 * The contract (docs/contract.md section 3) says the flags may appear in any
 * order, so walk argv instead of assuming positions. process.argv[0] is the
 * node binary and argv[1] is this script, so real arguments start at index 2.
 *
 *     node index.js -p "fix the tests"   ->  { prompt: "fix the tests" }
 *     node index.js                      ->  { prompt: null }  (chat mode, phase 2)
 */
function parseArgs(argv) {
  const options = { prompt: null };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-p" || arg === "--prompt") {
      // The prompt is the NEXT argument. The shell has already removed the
      // quotes, so a multi-word prompt arrives as a single element.
      if (i + 1 >= argv.length) {
        throw new Error("the " + arg + " flag needs a prompt after it");
      }
      options.prompt = argv[++i]; // ++i consumes the value so the loop skips it
    } else {
      // Better to stop than to guess: a typo like "-P" would otherwise be
      // silently ignored and the harness would send the wrong prompt.
      throw new Error("unknown argument: " + arg);
    }
  }
  return options;
}

/**
 * How long to wait for one API response before giving up.
 *
 * Without this a server that accepts the connection and then stalls would
 * hang the harness forever: fetch has no timeout of its own.
 */
const REQUEST_TIMEOUT_MS = 120000;

/**
 * How long to wait before each retry after an HTTP 429 (rate limited).
 *
 * The contract caps the TOTAL time spent sleeping at 5 seconds, so these must
 * add up to less than that: 0.5 + 1 + 2 = 3.5s, which leaves room for the
 * requests themselves. Three attempts after the first.
 */
const RETRY_DELAYS_MS = [500, 1000, 2000];

/**
 * Thrown when the API cannot be reached at all: wrong address, nothing
 * listening, DNS failure, no internet, or a request that timed out.
 *
 * Separate from ApiError because the two mean different things to the user.
 * ApiError means "the server answered and said no" (check your key, your
 * model name). NetworkError means "nobody answered" (check the URL, check
 * your connection).
 */
class NetworkError extends Error {
  constructor(url, cause) {
    const reason =
      cause && cause.name === "TimeoutError"
        ? "no response within " + REQUEST_TIMEOUT_MS / 1000 + "s"
        : describeCause(cause);
    super("cannot reach the model API at " + url + " (" + reason + ")");
    this.name = "NetworkError";
    this.cause = cause;
  }
}

/**
 * Dig the real reason out of a Node fetch failure.
 *
 * Node always rejects with a bare TypeError("fetch failed") and hides the
 * useful part one level down in e.cause, so walk the chain and take the first
 * thing worth printing:
 *
 *   [0] TypeError  "fetch failed"                            <- useless
 *   [1] Error      code=ENOTFOUND "getaddrinfo ENOTFOUND ..."  <- this
 *
 * Prefer .code (ECONNREFUSED, ENOTFOUND, ECONNRESET) because it is stable
 * and greppable; fall back to a message that is not "fetch failed".
 */
function describeCause(error) {
  for (let e = error; e; e = e.cause) {
    if (e.code) return e.code;
    if (e.message && e.message !== "fetch failed") return e.message;
  }
  return (error && error.message) || "unknown network error";
}

/**
 * Thrown when the API answers with status 400 or higher.
 *
 * The status is kept as its own field rather than only baked into the
 * message, because step 5 needs to test for 429 specifically to decide
 * whether retrying is worth it.
 */
class ApiError extends Error {
  constructor(status, detail) {
    super("API returned HTTP " + status + (detail ? ": " + detail : ""));
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
  }
}

/**
 * Squash text onto one short line, for printing inside an error message.
 *
 * Needed because a base URL that points at a web page instead of an API
 * answers with a whole minified HTML document, and dumping 500 characters of
 * it buries the one part the user needs: the status code at the front.
 */
function shorten(text, limit = 200) {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > limit ? oneLine.slice(0, limit) + "..." : oneLine;
}

/**
 * Read an error response body as text, returning "" instead of throwing.
 *
 * This runs on the failure path, where the body may be empty, truncated or
 * not JSON at all. Losing the detail is acceptable; losing the status code
 * because reading the body threw is not.
 */
async function safeText(response) {
  try {
    const body = (await response.text()).trim();

    // Providers wrap the real message in {"error": {"message": "..."}}.
    // Pull it out when it is there, fall back to the raw body when it is not.
    try {
      const parsed = JSON.parse(body);
      const message = parsed && parsed.error && (parsed.error.message || parsed.error);
      if (message) return String(message);
    } catch {
      /* not JSON - use the raw text below */
    }

    return shorten(body); // an HTML error page would otherwise flood the terminal
  } catch {
    return "";
  }
}

/**
 * Send a Chat Completions request and return the parsed JSON response.
 *
 * The request is a plain HTTP POST:
 *     URL:     <baseUrl>/chat/completions
 *     Headers: Content-Type: application/json
 *              Authorization: Bearer <apiKey>
 *     Body:    {"model": "...", "messages": [ {"role": "user", "content": "..."} ]}
 */
async function callLLM(baseUrl, apiKey, model, messages) {
  const url = baseUrl.replace(/\/+$/, "") + "/chat/completions";
  const body = {
    model: model,
    messages: messages,
  };

  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + apiKey,
      },
      body: JSON.stringify(body), // JS object -> JSON text
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (e) {
    // fetch rejects when the server can't be reached at all. Translate it
    // into a message that names the address and the reason.
    throw new NetworkError(url, e);
  }

  // Unlike Python's urllib, fetch does NOT reject on 4xx/5xx: as far as it is
  // concerned a 401 is a perfectly successful HTTP exchange. The status has to
  // be checked by hand, or the harness carries on and trips over a body that
  // holds an error object instead of "choices".
  if (!response.ok) {
    throw new ApiError(response.status, await safeText(response));
  }

  try {
    return await response.json(); // JSON text -> JS object
  } catch (e) {
    // A 200 whose body is not JSON: usually a proxy, a captive portal or a
    // base URL that points at a web page instead of an API.
    throw new Error("the API returned a response that is not valid JSON: " + e.message);
  }
}

/** Pause for a number of milliseconds. */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Call the model, retrying when the provider rate limits us.
 *
 * Free tiers return 429 constantly and the limit is usually per-minute, so
 * the very same request often succeeds half a second later. That makes 429
 * the one error worth retrying automatically.
 *
 * Nothing else is retried: a 401 means the key is wrong and will still be
 * wrong in two seconds, and resending a 400 just resends the same malformed
 * body. Retrying those would turn one clear error into a slow one.
 */
async function callLLMWithRetry(baseUrl, apiKey, model, messages) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await callLLM(baseUrl, apiKey, model, messages);
    } catch (e) {
      const rateLimited = e instanceof ApiError && e.status === 429;
      const triesLeft = attempt < RETRY_DELAYS_MS.length;
      if (!rateLimited || !triesLeft) throw e; // give up: let main() report it

      const delay = RETRY_DELAYS_MS[attempt];
      // stderr, so a slow run does not look like a hang
      console.error(
        "[rate limited: waiting " + delay + "ms, attempt " +
          (attempt + 2) + " of " + (RETRY_DELAYS_MS.length + 1) + "]"
      );
      await sleep(delay);
    }
  }
}

/**
 * Pull the assistant message out of a Chat Completions response.
 *
 * Reaching straight for data.choices[0].message throws a TypeError when a
 * provider answers 200 with a shape we did not expect, and the contract rules
 * out stack traces everywhere (section 4), not only on the paths that are
 * easy to foresee. Failing with a readable sentence keeps that promise.
 */
function assistantMessage(data) {
  const choice = data && Array.isArray(data.choices) ? data.choices[0] : undefined;
  if (!choice || !choice.message) {
    throw new Error("the API response contained no choices: " + shorten(JSON.stringify(data), 300));
  }
  return choice.message;
}

/**
 * Print the token usage of one response to stderr.
 *
 * stderr, not stdout, so that `node harness/index.js -p "..." > answer.txt`
 * captures the model's reply and nothing else. Diagnostics and answers travel
 * on separate streams; that split is what lets the harness be piped into
 * other tools later.
 *
 * `usage` is optional in the OpenAI-compatible schema and some providers omit
 * it, so missing counts are skipped rather than printed as "undefined".
 */
function reportUsage(usage) {
  if (!usage) return;
  const inTokens = usage.prompt_tokens;
  const outTokens = usage.completion_tokens;
  if (inTokens === undefined && outTokens === undefined) return;
  console.error("[tokens: " + (inTokens ?? "?") + " in, " + (outTokens ?? "?") + " out]");
}

async function main() {
  // Look for .env in the current folder, then in the folder above this file
  // (the repo root), so it is found even when you run the harness elsewhere.
  loadDotenv(".env");
  loadDotenv(path.join(__dirname, "..", ".env"));
  const baseUrl = process.env.LLM_BASE_URL || "";
  const apiKey = process.env.LLM_API_KEY || "";
  const model = process.env.LLM_MODEL || "";

  if (!baseUrl || !model) {
    console.error("Error: please set LLM_BASE_URL and LLM_MODEL (see .env.example).");
    return 1;
  }

  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error("Error: " + e.message);
    console.error('Usage: node harness/index.js -p "your prompt"');
    return 1;
  }

  // Chat mode (no -p) arrives in phase 2. Until then, fall back to a greeting
  // so that running the harness with no arguments still does something.
  const prompt = options.prompt !== null ? options.prompt : "Say hello in one short sentence.";

  // A conversation is just a list of messages. Each has a role and some content.
  const messages = [{ role: "user", content: prompt }];

  let data;
  try {
    data = await callLLMWithRetry(baseUrl, apiKey, model, messages);
  } catch (e) {
    console.error("Error: " + e.message);
    return 1;
  }

  // The response looks like:
  // {
  //   "choices": [ { "message": { "role": "assistant", "content": "Hello!" }, "finish_reason": "stop" } ],
  //   "usage":   { "prompt_tokens": 12, "completion_tokens": 3, "total_tokens": 15 }
  // }
  reportUsage(data.usage);

  let reply;
  try {
    reply = assistantMessage(data).content;
  } catch (e) {
    console.error("Error: " + e.message);
    return 1;
  }

  // content is null when the model answers with tool_calls instead of text.
  // Phase 1 handles that properly; here an empty line is enough.
  console.log(reply ?? "");
  return 0;
}

main().then((code) => {
  process.exitCode = code; // (process.exit() can cut off output that is still being written)
});
