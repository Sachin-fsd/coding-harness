/**
 * Slash commands, shared by chat mode and one-shot mode.
 *
 * `-p "/greet Ada"` must behave exactly as typing `/greet Ada` in a session
 * does, so the handling cannot live inside the chat loop. It lives here, and
 * both callers act on the outcome it returns.
 *
 * A command is either built in (/help, /clear, /exit) or the name of a skill.
 * Built-ins never reach the model; a skill becomes a user message.
 */

const { renderSkill } = require("./skills");

/**
 * Decide what a line beginning with "/" means.
 *
 * Returns an outcome rather than acting on the conversation itself, so that
 * the history stays owned by one place and it is obvious that only /clear can
 * replace it:
 *
 *   { kind: "exit" }                  leave, exit code 0
 *   { kind: "clear" }                 start the conversation again
 *   { kind: "handled" }               done, nothing to send
 *   { kind: "error" }                 done, but the command was not valid
 *   { kind: "message", content }      send this to the model as the user
 */
function handleCommand(input, skills = new Map()) {
  // Split on the first run of whitespace: everything after it is the
  // arguments, kept verbatim so a skill receives exactly what was typed.
  const match = /^(\/\S+)\s*([\s\S]*)$/.exec(input.trim());
  const command = match ? match[1] : input.trim();
  const args = match ? match[2].trim() : "";

  switch (command) {
    case "/exit":
      return { kind: "exit" };

    case "/clear":
      console.log("Conversation cleared.");
      return { kind: "clear" };

    case "/help":
      printHelp(skills);
      return { kind: "handled" };

    default: {
      const skill = skills.get(command.slice(1));
      if (skill) {
        // The user chose this skill deliberately, so its instructions go in
        // as a user message: the model treats them as the request itself,
        // not as a document to comment on.
        return { kind: "message", content: renderSkill(skill, args) };
      }

      console.log("Unknown command: " + command);
      console.log("Type /help to see the commands and skills.");
      return { kind: "error" };
    }
  }
}

/** Print the built-in commands, then the skills found in this project. */
function printHelp(skills = new Map()) {
  console.log("Commands:");
  console.log("  /help    show this list");
  console.log("  /clear   forget the conversation and start again");
  console.log("  /exit    leave the harness");

  if (skills.size) {
    console.log("");
    console.log("Skills:");
    const width = Math.max(...[...skills.keys()].map((n) => n.length));
    for (const skill of skills.values()) {
      console.log("  /" + skill.name.padEnd(width) + "  " + skill.description);
    }
  } else {
    console.log("");
    console.log("No skills found. Add one as skills/<name>/SKILL.md");
  }

  console.log("");
  console.log("Anything else is sent to the model as a message.");
}

module.exports = { handleCommand, printHelp };
