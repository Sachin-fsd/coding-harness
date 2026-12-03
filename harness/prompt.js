/**
 * The system prompt: the standing instructions sent with every request.
 *
 * It is the first message in the list, with role "system", and it shapes
 * every answer. Nothing else in the harness has this much influence per line,
 * because the model's only knowledge of its situation is what this text says.
 *
 * It is built fresh each time rather than stored as a constant, because parts
 * of it are facts about the machine that are only known at runtime - and in
 * later phases the list of available skills goes in here too.
 */

const os = require("os");

/**
 * Build the system prompt.
 *
 * Three jobs, in order of how much they change the model's behaviour:
 *
 * 1. Say what the model is and what it can do. Without this a chat-tuned
 *    model answers like a chatbot - describing how to edit a file instead of
 *    reading it.
 * 2. Give it the facts it cannot work out for itself: the working directory
 *    and the operating system. The model has no way to see either, and both
 *    are needed to write a correct path (and, from phase 3, a correct
 *    command: `ls` and `dir` are not the same thing).
 * 3. Set the house style. A terminal is not a chat window, so long prose and
 *    restated questions are noise here.
 */
function systemPrompt() {
  return [
    "You are a coding assistant running in the user's terminal.",
    "",
    "Environment:",
    "- Working directory: " + process.cwd(),
    "- Operating system: " + os.platform() + " (" + os.type() + ")",
    "",
    "How to work:",
    "- You have tools. Use them instead of guessing: read a file before you",
    "  describe it, change it, or answer a question about it.",
    "- File paths are relative to the working directory above.",
    "- If a tool returns an error, read it and react to it. Try a different",
    "  path or report the problem; do not repeat the same failing call.",
    "- Work in small steps and check the result of each one before going on.",
    "",
    "How to answer:",
    "- Keep answers short. This is a terminal, not a chat window.",
    "- Answer the question that was asked; do not restate it first.",
    "- Say plainly when you could not do something, and why.",
  ].join("\n");
}

module.exports = { systemPrompt };
