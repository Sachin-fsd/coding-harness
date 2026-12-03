/**
 * Everything that talks HTTP to the model.
 *
 * The agent loop that grows on top of this should never have to think about
 * status codes, retries or malformed bodies. It asks for a response and gets
 * either a usable message or an Error whose message is worth printing as-is.
 */

const { sleep, shorten } = require("./util");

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
async function callLLM(config, messages, tools) {
  const { baseUrl, apiKey, model } = config;
  const url = baseUrl.replace(/\/+$/, "") + "/chat/completions";
  const body = {
    model: model,
    messages: messages,
  };

  // Only send "tools" when there are some. An empty list is not the same as
  // no list to every provider, and some reject it outright.
  if (tools && tools.length) {
    body.tools = tools;
  }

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
async function callLLMWithRetry(config, messages, tools) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await callLLM(config, messages, tools);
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

module.exports = {
  ApiError,
  NetworkError,
  callLLM,
  callLLMWithRetry,
  assistantMessage,
  REQUEST_TIMEOUT_MS,
  RETRY_DELAYS_MS,
};
