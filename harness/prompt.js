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
 * 4. List the skills by name and description only, so the model knows what
 *    it could load without paying for the contents on every request.
 */
function systemPrompt(skills = new Map()) {
  const lines = [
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
  ];

  // Only the names and one-line descriptions go here, never the instructions
  // themselves. This text is resent with every request, so the full bodies
  // would be paid for on every call and would bury the parts that matter.
  // use_skill fetches the instructions when a skill is actually chosen.
  if (skills.size) {
    lines.push("");
    lines.push("Skills available (call use_skill with the name to load one):");
    for (const skill of skills.values()) {
      lines.push("- " + skill.name + ": " + skill.description);
    }
    lines.push("");
    lines.push(
      "A skill holds instructions for one kind of job. Load one when it " +
        "matches the task, then follow what it says."
    );
  }

  return lines.join("\n");
}

module.exports = { systemPrompt };
