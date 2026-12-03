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
const { handleCommand } = require("./commands");

/** Written before each prompt, on stderr so stdout holds only answers. */
const PROMPT = "> ";

/**
 * Start a fresh conversation: just the system message.
 *
 * Used at startup and by /clear, so the two cannot drift apart.
 */
function newConversation(skills) {
  return [{ role: "system", content: systemPrompt(skills) }];
}

/**
 * Run the chat session until /exit or end of input.
 *
 * @param reader   the shared line reader
 * @param context  passed to the tools; its approve() reads from that same
 *                 reader, so a permission answer is simply the next line
 */
async function runChat(config, reader, context, skills = new Map()) {
  let messages = newConversation(skills);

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

    let message = input;

    if (input.startsWith("/")) {
      const outcome = handleCommand(input, skills);

      if (outcome.kind === "exit") return 0;
      if (outcome.kind === "clear") messages = newConversation(skills);

      // Built-ins and typos are finished with; only a skill produces
      // something to send on to the model.
      if (outcome.kind !== "message") continue;
      message = outcome.content;
    }

    messages.push({ role: "user", content: message });

    // The loop appends the assistant's reply to `messages` itself, which is
    // what makes the next turn able to refer back to this one.
    console.log(await agentLoop(config, messages, context));
  }
}

module.exports = { runChat, newConversation };
