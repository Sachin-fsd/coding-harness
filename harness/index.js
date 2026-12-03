/**
 * My Coding Harness - entry point
 * ================================
 *
 * A coding assistant that runs in the terminal: it talks to an LLM, runs the
 * tools the model asks for, and keeps going until the task is done.
 *
 * Run it (Node.js 18 or newer - it has fetch built in):
 *     node harness/index.js -p "your prompt"    one prompt, then exit
 *     node harness/index.js                     an interactive session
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
 *   agent.js   the agent loop
 *   prompt.js  the system prompt
 *   chat.js    chat mode and the slash commands
 *   input.js   one line-at-a-time reader for stdin
 *   permissions.js  the approval prompt for risky tools
 *   commands.js  slash commands, shared by both modes
 *   skills.js  finding and rendering SKILL.md files
 *   config.js  settings from the environment and .env
 *   api.js     HTTP to the model: retries, error types, response unwrapping
 *   cli.js     flag parsing and stderr diagnostics
 *   tools.js   the tools the model may ask for, and how they run
 *   util.js    small shared helpers
 */

const { loadConfig } = require("./config");
const { agentLoop } = require("./agent");
const { parseArgs } = require("./cli");
const { systemPrompt } = require("./prompt");
const { runChat } = require("./chat");
const { createLineReader } = require("./input");
const { createApprover } = require("./permissions");
const { discoverSkills } = require("./skills");
const { handleCommand } = require("./commands");

/**
 * Answer a single prompt and print the reply.
 */
async function runOnce(config, prompt, context, skills) {
  // A slash command given with -p behaves exactly as it does when typed in a
  // session, which is why the handling is shared rather than living in the
  // chat loop. /exit and /help do their job and the harness stops; a skill
  // becomes the user message.
  let message = prompt;

  if (prompt.startsWith("/")) {
    const outcome = handleCommand(prompt, skills);
    if (outcome.kind === "message") message = outcome.content;
    else return outcome.kind === "error" ? 1 : 0;
  }

  // A conversation is just a list of messages. Each has a role and some
  // content. This array is the agent's whole memory.
  //
  // The system message always comes first: it is the model's only knowledge
  // of where it is running and how it is meant to behave.
  const messages = [
    { role: "system", content: systemPrompt(skills) },
    { role: "user", content: message },
  ];
  console.log(await agentLoop(config, messages, context));
  return 0;
}

async function main() {
  let options;
  let config;
  try {
    options = parseArgs(process.argv.slice(2));
    config = loadConfig();
  } catch (e) {
    console.error("Error: " + e.message);
    console.error('Usage: node harness/index.js [-p "your prompt"] [--yes]');
    return 1;
  }

  // The single place where anything thrown below becomes a message and an
  // exit code. Every failure path in the harness ends up here, which is what
  // makes "the user never sees a stack trace" a property of the structure
  // rather than something to remember at each call site.
  // One reader for the whole run. Both the chat loop and the permission
  // prompt take lines from it, in turn - which is what makes "the answer to
  // a permission question is the next line of stdin" true in both modes.
  // Found once at startup: the list goes into the system prompt, and the
  // names double as slash commands.
  const skills = discoverSkills();

  const reader = createLineReader();
  // The tools' view of the run: who to ask for permission, and which skills
  // exist. Passed down rather than reached for globally, so a phase 5
  // subagent could be given a different one.
  const context = {
    approve: createApprover({ autoApprove: options.autoApprove, reader }),
    skills,
  };

  try {
    // -p means one prompt and exit; no -p means an interactive session.
    // One-shot still needs the reader: a permission prompt can appear there
    // too, and with nothing on stdin the answer is EOF, meaning no.
    if (options.prompt !== null) {
      return await runOnce(config, options.prompt, context, skills);
    }

    return await runChat(config, reader, context, skills);
  } catch (e) {
    console.error("Error: " + e.message);
    return 1;
  } finally {
    reader.close(); // or node keeps the process alive waiting on stdin
  }
}

main().then((code) => {
  process.exitCode = code; // (process.exit() can cut off output still being written)
});
