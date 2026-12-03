/**
 * Chat mode: many turns, with the conversation kept between them.
 *
 * The difference from one-shot mode is memory. The model remembers nothing
 * between requests, so "what is my name?" can only work if the harness sends
 * the earlier turns again. That is all a conversation is: one array that
 * keeps growing, resent in full every time.
 *
 * Slash commands are handled here and never reach the model, because they
 * are instructions to the harness, not questions for the model.
 */

const { agentLoop } = require("./agent");
const { systemPrompt } = require("./prompt");

/** Written before each prompt, on stderr so stdout holds only answers. */
const PROMPT = "> ";

/**
 * Start a fresh conversation: just the system message.
 *
 * Used at startup and by /clear, so the two cannot drift apart.
 */
function newConversation() {
  return [{ role: "system", content: systemPrompt() }];
}

/**
 * Run the chat session until /exit or end of input.
 *
 * @param reader   the shared line reader
 * @param context  passed to the tools; its approve() reads from that same
 *                 reader, so a permission answer is simply the next line
 */
async function runChat(config, reader, context) {
  let messages = newConversation();

  for (;;) {
    process.stderr.write(PROMPT);

    const line = await reader.nextLine();

    // null means the input ended: a pipe ran dry, or the user pressed
    // Ctrl+D. Both mean the session is over, and exiting with 0 is correct -
    // nothing went wrong.
    if (line === null) {
      process.stderr.write("\n");
      return 0;
    }

    const input = line.trim();
    if (!input) continue; // a blank line is not a question

    if (input.startsWith("/")) {
      const outcome = handleCommand(input);

      if (outcome.exit) return 0;
      if (outcome.clear) messages = newConversation();
      continue; // a command never goes to the model
    }

    messages.push({ role: "user", content: input });

    // The loop appends the assistant's reply to `messages` itself, which is
    // what makes the next turn able to refer back to this one.
    console.log(await agentLoop(config, messages, context));
  }
}

/**
 * Deal with a line that starts with "/".
 *
 * Returns what the caller should do about the conversation, rather than
 * touching it directly: keeping the array in one place makes it obvious that
 * only /clear can replace it.
 */
function handleCommand(input) {
  const [command] = input.split(/\s+/);

  switch (command) {
    case "/exit":
      return { exit: true };

    case "/clear":
      console.log("Conversation cleared.");
      return { clear: true };

    case "/help":
      printHelp();
      return {};

    default:
      // Not an error worth exiting over: a typo in chat should just say so
      // and leave the session running.
      console.log("Unknown command: " + command);
      console.log("Type /help to see the commands.");
      return {};
  }
}

function printHelp() {
  console.log("Commands:");
  console.log("  /help    show this list");
  console.log("  /clear   forget the conversation and start again");
  console.log("  /exit    leave the harness");
  console.log("");
  console.log("Anything else is sent to the model as a message.");
}

module.exports = { runChat, newConversation, handleCommand };
