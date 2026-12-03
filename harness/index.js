/**
 * My Coding Harness - entry point
 * ================================
 *
 * A coding assistant that runs in the terminal: it talks to an LLM, runs the
 * tools the model asks for, and keeps going until the task is done.
 *
 * Run it (Node.js 18 or newer - it has fetch built in):
 *     node harness/index.js -p "your prompt"
 *
 * Settings come from the environment or a .env file (see .env.example):
 *     LLM_BASE_URL   e.g. https://api.groq.com/openai/v1
 *     LLM_API_KEY    your key from the provider's website
 *     LLM_MODEL      a model name from the provider, e.g. openai/gpt-oss-120b
 *
 * No npm packages: the HTTP calls and the agent loop are written by hand.
 *
 * Layout
 *   index.js   this file - wiring, and the one-shot run
 *   config.js  settings from the environment and .env
 *   api.js     HTTP to the model: retries, error types, response unwrapping
 *   cli.js     flag parsing and stderr diagnostics
 *   tools.js   the tools the model may ask for, and how they run
 *   util.js    small shared helpers
 */

const { loadConfig } = require("./config");
const { callLLMWithRetry, assistantMessage } = require("./api");
const { parseArgs, reportUsage } = require("./cli");
const { toolSchemas } = require("./tools");

/**
 * Answer a single prompt and print the reply.
 *
 * Still one request: the model is now told which tools exist, but handling a
 * tool call it asks for comes in the next step.
 */
async function runOnce(config, prompt) {
  // A conversation is just a list of messages. Each has a role and some content.
  const messages = [{ role: "user", content: prompt }];

  // The response looks like:
  // {
  //   "choices": [ { "message": { "role": "assistant", "content": "Hello!" }, "finish_reason": "stop" } ],
  //   "usage":   { "prompt_tokens": 12, "completion_tokens": 3, "total_tokens": 15 }
  // }
  // The tools list goes with every request: the model has no memory of it
  // from one call to the next, so leaving it out of a later request would
  // quietly take the tools away mid-task.
  const data = await callLLMWithRetry(config, messages, toolSchemas());
  reportUsage(data.usage);

  // content is null when the model answers with tool_calls instead of text.
  // Phase 1 handles that properly; here an empty line is enough.
  console.log(assistantMessage(data).content ?? "");
}

async function main() {
  let options;
  let config;
  try {
    options = parseArgs(process.argv.slice(2));
    config = loadConfig();
  } catch (e) {
    console.error("Error: " + e.message);
    console.error('Usage: node harness/index.js -p "your prompt"');
    return 1;
  }

  // Chat mode (no -p) arrives in phase 2. Until then, fall back to a greeting
  // so that running the harness with no arguments still does something.
  const prompt = options.prompt !== null ? options.prompt : "Say hello in one short sentence.";

  // The single place where anything thrown below becomes a message and an
  // exit code. Every failure path in the harness ends up here, which is what
  // makes "the user never sees a stack trace" a property of the structure
  // rather than something to remember at each call site.
  try {
    await runOnce(config, prompt);
    return 0;
  } catch (e) {
    console.error("Error: " + e.message);
    return 1;
  }
}

main().then((code) => {
  process.exitCode = code; // (process.exit() can cut off output still being written)
});
