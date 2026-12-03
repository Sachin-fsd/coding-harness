/**
 * The agent loop: the part that makes this an agent rather than a chatbot.
 *
 * A single request/response cannot finish a real task, because the model
 * learns what it needs one tool result at a time. Reading a file may tell it
 * which other file to read. So the harness keeps going round:
 *
 *   send the conversation  ->  reply is text?        ->  done, that's the answer
 *                          ->  reply is tool calls?  ->  run them, append the
 *                                                        results, send again
 *
 * That is the whole idea. Everything else in this project - permissions,
 * skills, subagents - hangs off this loop.
 */

const { callLLMWithRetry, assistantMessage } = require("./api");
const { toolSchemas, runToolCalls } = require("./tools");
const { reportUsage } = require("./cli");

/**
 * How many times round the loop before giving up on one task.
 *
 * A model can get stuck asking for the same tool forever - usually because a
 * tool keeps returning an error it cannot act on. Without a ceiling that is
 * an infinite loop burning tokens and rate limit on every pass. The contract
 * suggests about 20 and fails a harness that sends more than 50 requests for
 * one task.
 */
const MAX_STEPS = 20;

/**
 * Work on a conversation until the model gives a final text answer.
 *
 * `messages` is modified in place and is the agent's entire memory: the
 * model itself remembers nothing between requests, so this array is where
 * the conversation actually lives.
 *
 * @param context   passed to the tools: { approve } for permission prompts
 * @returns {Promise<string>} the model's final answer
 */
async function agentLoop(config, messages, context = {}) {
  for (let step = 1; step <= MAX_STEPS; step++) {
    const data = await callLLMWithRetry(config, messages, toolSchemas(context));
    reportUsage(data.usage);

    const message = assistantMessage(data);

    // Append the reply before deciding what it was. It belongs in the history
    // either way: as the tool request the results answer, or as the assistant
    // turn that a later question in chat mode refers back to.
    messages.push(message);

    // No tool calls means this is the answer, and the loop is done.
    if (!message.tool_calls || message.tool_calls.length === 0) {
      return message.content ?? "";
    }

    // Otherwise run every call in this reply and append one result each. A
    // model may ask for several at once, and runToolCalls pairs each result
    // to its call by tool_call_id.
    messages.push(...(await runToolCalls(message.tool_calls, context)));
  }

  // Out of steps. Report it on stderr and return a sentence rather than
  // throwing: in chat mode one runaway task must not kill the session, and
  // the user still deserves to be told the task is unfinished.
  console.error("[stopped after " + MAX_STEPS + " steps without a final answer]");
  return (
    "I stopped after " + MAX_STEPS + " steps without finishing. " +
    "The task may need to be broken into smaller pieces."
  );
}

module.exports = { agentLoop, MAX_STEPS };
