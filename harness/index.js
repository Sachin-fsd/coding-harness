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
const { toolSchemas, runToolCalls } = require("./tools");

/**
 * Work on a conversation until the model answers with text, and return that
 * answer.
 *
 * The cycle is: send the messages, and if the reply is a tool call rather
 * than an answer, run it, append the result, and send everything again. The
 * model sees its own request and the result side by side, so it can use the
 * result in its next reply.
 *
 *   user -> assistant(tool_calls) -> tool(result) -> assistant("the answer")
 *
 * One round trip is handled here. Phase 2 turns this into a real loop so the
 * model can take many steps.
 */
async function runTurn(config, messages) {
  // The tools list goes with every request: the model has no memory of it
  // from one call to the next, so leaving it out of a later request would
  // quietly take the tools away mid-task.
  let data = await callLLMWithRetry(config, messages, toolSchemas());
  reportUsage(data.usage);

  let message = assistantMessage(data);

  if (message.tool_calls && message.tool_calls.length) {
    // Append the assistant message exactly as it arrived. The API matches
    // each tool result to the call that asked for it, so dropping or
    // rebuilding this message means a 400 - and "arguments" has to stay the
    // JSON *string* it came as, which keeping the original object ensures.
    messages.push(message);

    // One tool message per call, each carrying its tool_call_id.
    messages.push(...(await runToolCalls(message.tool_calls)));

    // Ask again, now that the conversation contains the results.
    data = await callLLMWithRetry(config, messages, toolSchemas());
    reportUsage(data.usage);
    message = assistantMessage(data);
  }

  // content is null when a model replies with tool calls and no text.
  return message.content ?? "";
}

/**
 * Answer a single prompt and print the reply.
 */
async function runOnce(config, prompt) {
  // A conversation is just a list of messages. Each has a role and some content.
  const messages = [{ role: "user", content: prompt }];
  console.log(await runTurn(config, messages));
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
