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
const { spawn } = require("child_process");

const { shorten } = require("./util");
const { reportToolCall } = require("./cli");
const { renderSkill } = require("./skills");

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


/**
 * How long a command may run before it is killed, in seconds.
 *
 * Read at call time, not at import, because the tests set
 * LLM_COMMAND_TIMEOUT per run. Some commands never end on their own - a dev
 * server, a `tail -f` - and without a limit the harness would hang forever
 * on one tool call.
 */
function commandTimeoutSeconds() {
  const raw = Number(process.env.LLM_COMMAND_TIMEOUT);
  return Number.isFinite(raw) && raw > 0 ? raw : 30;
}

/**
 * write_file: create or replace a file.
 */
const writeFile = {
  needsPermission: true,

  schema: {
    name: "write_file",
    description:
      "Create a file, or completely replace an existing one, with the given " +
      "content. Missing parent folders are created. Always send the full " +
      "new content of the file, not a fragment or a diff.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Path to the file, relative to the project folder",
        },
        content: {
          type: "string",
          description: "The complete new content of the file",
        },
      },
      required: ["path", "content"],
    },
  },

  /** What the user is shown before approving. */
  describe(args) {
    const exists = fs.existsSync(path.resolve(process.cwd(), args.path));
    return (
      (exists ? "Overwrite" : "Create") + " " + args.path +
      " (" + args.content.length + " characters)"
    );
  },

  async run(args) {
    const filePath = path.resolve(process.cwd(), args.path);

    // The model is told to send whole files, so a write to a folder that does
    // not exist yet is normal, not an error: "write tests/test_app.py" should
    // not fail because tests/ is missing.
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    await fs.promises.writeFile(filePath, args.content, "utf8");

    return "Wrote " + args.content.length + " characters to " + args.path;
  },
};

/**
 * run_command: run a shell command in the project folder.
 *
 * This is the tool that makes the harness useful and dangerous in equal
 * measure. With it the model can work like a developer - write code, run the
 * tests, read the failure, fix the code - and it can also delete things.
 * Hence needsPermission.
 */
const runCommand = {
  needsPermission: true,

  schema: {
    name: "run_command",
    description:
      "Run a shell command in the project folder and return its exit code, " +
      "stdout and stderr. Use it to run tests, list files, install packages " +
      "or try the code you just wrote. Prefer one command per call so you " +
      "can see which step failed.",
    parameters: {
      type: "object",
      properties: {
        command: {
          type: "string",
          description: "The shell command to run, e.g. python -m pytest -q",
        },
      },
      required: ["command"],
    },
  },

  describe(args) {
    return "Run: " + args.command;
  },

  async run(args) {
    const timeoutSeconds = commandTimeoutSeconds();
    const result = await shell(args.command, timeoutSeconds * 1000);

    if (result.spawnError) {
      return "Error: could not start the command: " + result.spawnError;
    }

    // Report the exit code first: it is the one line that says whether this
    // worked, and the model reads the result from the top.
    const parts = [];
    if (result.timedOut) {
      parts.push(
        "Error: command timed out after " + timeoutSeconds + " seconds and was killed."
      );
    } else {
      parts.push("exit code: " + result.code);
    }

    // Both streams are included, labelled. stderr matters most: a stack
    // trace or a compiler error is exactly what the model needs to fix the
    // problem, and it almost never arrives on stdout.
    if (result.stdout) parts.push("stdout:\n" + result.stdout.trimEnd());
    if (result.stderr) parts.push("stderr:\n" + result.stderr.trimEnd());
    if (!result.stdout && !result.stderr) parts.push("(no output)");

    return parts.join("\n");
  },
};

/**
 * Run a command in a shell and collect its output.
 *
 * Never rejects: a command that fails is a normal outcome that the model
 * should be told about, not an exception.
 *
 * Two details worth knowing:
 *
 * - The child is started in its own process group (detached) so that a
 *   timeout can kill the whole group. Killing just the shell would leave a
 *   `sh -c "python server.py"` grandchild running after the harness moved on.
 * - Output is collected only up to a ceiling. A command printing 200 MB
 *   would otherwise be buffered in full before being truncated for the
 *   model, for no benefit.
 */
function shell(command, timeoutMs) {
  return new Promise((resolve) => {
    const detached = process.platform !== "win32";

    let child;
    try {
      child = spawn(command, { shell: true, cwd: process.cwd(), detached });
    } catch (e) {
      resolve({ spawnError: e.message });
      return;
    }

    const collectLimit = MAX_RESULT_CHARS * 2;
    let stdout = "";
    let stderr = "";
    let collected = 0;
    let timedOut = false;
    let settled = false;

    const collect = (chunk, which) => {
      if (collected >= collectLimit) return;
      const text = chunk.toString();
      collected += text.length;
      if (which === "out") stdout += text;
      else stderr += text;
    };

    const timer = setTimeout(() => {
      timedOut = true;
      kill(child, detached);
    }, timeoutMs);

    child.stdout.on("data", (c) => collect(c, "out"));
    child.stderr.on("data", (c) => collect(c, "err"));

    const finish = (extra) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, timedOut, ...extra });
    };

    child.on("error", (e) => finish({ spawnError: e.message }));
    child.on("close", (code, signal) => finish({ code: code === null ? "killed by " + signal : code }));
  });
}

/** Kill a child and, where the platform allows it, everything it started. */
function kill(child, detached) {
  try {
    if (detached) process.kill(-child.pid, "SIGKILL"); // negative pid = the group
    else child.kill("SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
  }
}

/**
 * use_skill: let the model load a skill's instructions itself.
 *
 * The other half of the two ways in. The user types /explain when they know
 * which skill they want; the model calls use_skill when it works that out on
 * its own, having seen the one-line descriptions in the system prompt.
 *
 * No permission needed: reading instructions changes nothing. What the model
 * then does with them is governed by the tools those actions go through.
 */
const useSkill = {
  schema: {
    name: "use_skill",
    description:
      "Load the full instructions for one of the available skills, by name. " +
      "The skills and what they are for are listed in the system prompt. " +
      "Load a skill when it matches the task, then follow its instructions.",
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "The skill's name, exactly as listed, e.g. project-stats",
        },
      },
      required: ["name"],
    },
  },

  async run(args, context) {
    const skills = context.skills || new Map();
    const skill = skills.get(args.name);

    if (!skill) {
      // Listing the real names turns a wrong guess into a one-step recovery
      // instead of a dead end.
      const names = [...skills.keys()];
      return (
        "Error: no skill named " + JSON.stringify(args.name) + ". " +
        (names.length ? "Available skills: " + names.join(", ") : "This project has no skills.")
      );
    }

    // Same rendering the /name command uses, so a skill behaves identically
    // whoever loaded it.
    return renderSkill(skill);
  },
};

/** Every tool, looked up by the name the model uses. */
const TOOLS = {
  [readFile.schema.name]: readFile,
  [writeFile.schema.name]: writeFile,
  [runCommand.schema.name]: runCommand,
  [useSkill.schema.name]: useSkill,
};

/**
 * The "tools" list to send with each request.
 *
 * Built from the same objects that execute the calls, so a tool cannot be
 * advertised to the model without being runnable, or renamed in one place
 * and not the other.
 */
function toolSchemas({ skills } = {}) {
  return Object.values(TOOLS)
    // Hide use_skill when the project has no skills. Advertising a tool whose
    // every call can only fail wastes tokens and invites the model to try it.
    .filter((tool) => tool !== useSkill || (skills && skills.size > 0))
    .map((tool) => ({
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
 * @param {object} context    { approve } - asked before a risky tool runs
 */
async function runTool(name, argsJson, context = {}) {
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

  // Ask before anything that can change or destroy something. The check sits
  // here, in the one place every tool call passes through, rather than inside
  // each tool: a new tool is then guarded by declaring needsPermission, and
  // cannot forget to ask.
  if (tool.needsPermission) {
    const describe = tool.describe ? tool.describe(args) : name;
    const approve = context.approve;
    const allowed = approve ? await approve(describe) : false;

    if (!allowed) {
      // "denied" is a result, not an exception: the loop continues and the
      // model can offer something else instead.
      return "Denied: the user did not allow this " + name + " call.";
    }
  }

  let result;
  try {
    result = await tool.run(args, context);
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
async function runToolCalls(toolCalls, context) {
  const messages = [];

  for (const call of toolCalls) {
    const fn = call.function || {};
    const result = await runTool(fn.name, fn.arguments, context);
    messages.push({
      role: "tool",
      tool_call_id: call.id,
      content: result,
    });
  }

  return messages;
}

module.exports = { TOOLS, toolSchemas, runTool, runToolCalls, MAX_RESULT_CHARS };
