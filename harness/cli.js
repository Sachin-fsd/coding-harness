/**
 * The command line: reading flags, and writing diagnostics to stderr.
 */

const { shorten } = require("./util");

/**
 * Read the command line into a small options object.
 *
 * The contract (docs/contract.md section 3) says the flags may appear in any
 * order, so walk argv instead of assuming positions. process.argv[0] is the
 * node binary and argv[1] is this script, so real arguments start at index 2.
 *
 *     node index.js -p "fix it"          ->  { prompt: "fix it", autoApprove: false }
 *     node index.js --yes -p "fix it"    ->  { prompt: "fix it", autoApprove: true }
 *     node index.js                      ->  { prompt: null }  (chat mode)
 */
function parseArgs(argv) {
  const options = { prompt: null, autoApprove: false };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-p" || arg === "--prompt") {
      // The prompt is the NEXT argument. The shell has already removed the
      // quotes, so a multi-word prompt arrives as a single element.
      if (i + 1 >= argv.length) {
        throw new Error("the " + arg + " flag needs a prompt after it");
      }
      options.prompt = argv[++i]; // ++i consumes the value so the loop skips it
    } else if (arg === "--yes" || arg === "-y") {
      // Answer yes to every permission question. Only sane in a scratch
      // folder, and the tests need it to drive the tools without a human.
      options.autoApprove = true;
    } else {
      // Better to stop than to guess: a typo like "-P" would otherwise be
      // silently ignored and the harness would send the wrong prompt.
      throw new Error("unknown argument: " + arg);
    }
  }
  return options;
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

/**
 * Show a tool call on stderr as it happens.
 *
 * Without this the harness goes quiet for seconds at a time and there is no
 * way to tell a slow model from a tool that has hung. It also makes a wrong
 * tool call obvious straight away, which is most of debugging a harness.
 *
 * stderr again, so the model's answer on stdout stays clean.
 */
function reportToolCall(name, args) {
  const shown = Object.entries(args || {})
    .map(([key, value]) => key + "=" + shorten(JSON.stringify(value), 60))
    .join(" ");
  console.error("[tool] " + name + (shown ? " " + shown : ""));
}

module.exports = { parseArgs, reportUsage, reportToolCall };
