/**
 * The tools the model is allowed to ask for.
 *
 * The model can only read and write text, so it never touches a file itself.
 * It replies "please run read_file with path=notes.txt" and this module does
 * the work. Everything the model can reach into the real world goes through
 * here, which is also where phase 3 will put the permission prompts.
 *
 * Each tool is one object with two halves:
 *
 *   schema  what the model is told: name, description, argument shape. This
 *           is the model's entire knowledge of the tool, so the wording is
 *           part of the code, not decoration.
 *   run     what actually happens, as a plain async function.
 */

const fs = require("fs");
const path = require("path");

const { shorten } = require("./util");
const { reportToolCall } = require("./cli");

/**
 * How much of a tool result is sent to the model.
 *
 * A tool that returns a 2 MB log would fill the whole context window in one
 * step and leave no room for the model to reason about it. The contract sets
 * about 10,000 characters for run_command; the same ceiling is applied to
 * every tool, because one careless read_file on a minified bundle costs just
 * as much.
 */
const MAX_RESULT_CHARS = 10000;

/**
 * read_file: return the text of a file in the project.
 *
 * The description is written for the model, not for a human reader. It says
 * what the tool is for and what the path is relative to, because those are
 * the two things the model gets wrong when the wording is vague.
 */
const readFile = {
  schema: {
    name: "read_file",
    description:
      "Read a text file from the project and return its contents. " +
      "Use this before editing or discussing a file, so you work from what " +
      "the file actually contains rather than a guess.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description:
            "Path to the file, relative to the project folder, e.g. src/app.js",
        },
      },
      required: ["path"],
    },
  },

  async run(args) {
    const filePath = path.resolve(process.cwd(), args.path);
    return await fs.promises.readFile(filePath, "utf8");
  },
};

/** Every tool, looked up by the name the model uses. */
const TOOLS = {
  [readFile.schema.name]: readFile,
};

/**
 * The "tools" list to send with each request.
 *
 * Built from the same objects that execute the calls, so a tool cannot be
 * advertised to the model without being runnable, or renamed in one place
 * and not the other.
 */
function toolSchemas() {
  return Object.values(TOOLS).map((tool) => ({
    type: "function",
    function: tool.schema,
  }));
}

/**
 * Run one tool call and return its result as a string.
 *
 * This never throws. Every failure comes back as a string containing the word
 * "Error" and the reason, because an error is information the model can act
 * on: told "Error: file not found: notes.txt" it can try another path or say
 * the file is missing. A thrown exception would instead end the task, and the
 * model would never learn why.
 *
 * @param {string} name       the tool the model asked for
 * @param {string} argsJson   the raw "arguments" string from the response
 */
async function runTool(name, argsJson) {
  const tool = TOOLS[name];
  if (!tool) {
    // The model invented a tool. Say so, and list what does exist: a capable
    // model will correct itself on the next turn.
    return (
      "Error: unknown tool " + JSON.stringify(name) +
      ". Available tools: " + Object.keys(TOOLS).join(", ")
    );
  }

  // "arguments" is a JSON *string*, not an object, and a model under load
  // does sometimes emit a truncated or malformed one.
  let args;
  try {
    args = JSON.parse(argsJson || "{}");
  } catch (e) {
    return "Error: could not parse the arguments for " + name + ": " + e.message;
  }

  // Check the arguments the schema marks as required, rather than letting a
  // missing one surface as a confusing failure deeper in the tool.
  for (const required of tool.schema.parameters.required || []) {
    if (typeof args[required] !== "string" || args[required] === "") {
      return (
        "Error: " + name + " needs a non-empty string argument " +
        JSON.stringify(required) + "."
      );
    }
  }

  reportToolCall(name, args);

  let result;
  try {
    result = await tool.run(args);
  } catch (e) {
    return "Error: " + name + " failed: " + describeFsError(e, args.path);
  }

  return truncate(String(result ?? ""));
}

/**
 * Turn a Node filesystem error into a sentence.
 *
 * Node's own message ("ENOENT: no such file or directory, open
 * '/long/absolute/path'") leaks the absolute path and buries the point. The
 * model reads this text, so it should say plainly what went wrong.
 *
 * `requested` is the path the model asked for, needed because not every
 * Node error carries one: ENOENT is raised by open() and has error.path,
 * while EISDIR is raised later by read() and has nothing.
 */
function describeFsError(error, requested) {
  const where =
    (error.path ? path.relative(process.cwd(), error.path) || error.path : "") ||
    requested ||
    "that path";
  switch (error.code) {
    case "ENOENT":
      return "file not found: " + where;
    case "EISDIR":
      return where + " is a directory, not a file";
    case "EACCES":
      return "permission denied: " + where;
    case "ERR_INVALID_ARG_VALUE":
      return "invalid path";
    default:
      return shorten(error.message, 300);
  }
}

/** Cut a tool result down to size, saying so when something was removed. */
function truncate(text) {
  if (text.length <= MAX_RESULT_CHARS) return text;
  const removed = text.length - MAX_RESULT_CHARS;
  return (
    text.slice(0, MAX_RESULT_CHARS) +
    "\n\n[... " + removed + " more characters were cut off. " +
    "Narrow the request if you need the rest.]"
  );
}

/**
 * Run every tool call in one assistant message and return the tool messages
 * that answer them.
 *
 * The model may ask for several tools at once, so this returns a list. Each
 * reply must carry the tool_call_id of the call it answers: that id, not the
 * order, is what pairs them up, and the API returns 400 if one is missing or
 * unmatched.
 *
 * Results are always strings. A tool message with a non-string content is
 * another 400.
 */
async function runToolCalls(toolCalls) {
  const messages = [];

  for (const call of toolCalls) {
    const fn = call.function || {};
    const result = await runTool(fn.name, fn.arguments);
    messages.push({
      role: "tool",
      tool_call_id: call.id,
      content: result,
    });
  }

  return messages;
}

module.exports = { TOOLS, toolSchemas, runTool, runToolCalls, MAX_RESULT_CHARS };
