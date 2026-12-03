/**
 * The command line: reading flags, and writing diagnostics to stderr.
 */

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

module.exports = { parseArgs, reportUsage };
