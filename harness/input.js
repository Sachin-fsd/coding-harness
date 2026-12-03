/**
 * Reading lines from stdin, one at a time, on demand.
 *
 * Two different places need a line of input, and they take turns:
 *
 *   - the chat loop, asking for the next user message
 *   - the permission prompt in phase 3, asking "run this command? (y/n)"
 *
 * So the harness cannot simply iterate over stdin in one place. Both pull
 * from this one reader instead, which keeps a queue of lines that have
 * arrived and a queue of callers waiting for one. Whoever asks first gets
 * the next line.
 *
 * Doing it any other way - a second readline interface, say - loses lines:
 * two readers on one stdin each consume whatever they happen to see first.
 */

const readline = require("readline");

/**
 * Create a line reader over a stream (stdin by default).
 *
 * @returns {{nextLine: () => Promise<string|null>, close: () => void}}
 *   nextLine resolves with the next line, or null once input has ended
 *   (EOF / Ctrl+D). Returning null rather than throwing makes "the input
 *   ended" an ordinary answer that every caller has to handle.
 */
function createLineReader(stream = process.stdin) {
  const rl = readline.createInterface({ input: stream, terminal: false });

  const lines = [];    // arrived, not yet asked for
  const waiting = [];  // asked for, not yet arrived
  let ended = false;

  rl.on("line", (line) => {
    // Hand the line straight to a waiting caller if there is one, so that a
    // prompt gets its answer without a round trip through the queue.
    const next = waiting.shift();
    if (next) next(line);
    else lines.push(line);
  });

  rl.on("close", () => {
    ended = true;
    // Everyone still waiting is told the input ended, or they would hang
    // forever on a closed stream.
    while (waiting.length) waiting.shift()(null);
  });

  return {
    nextLine() {
      if (lines.length) return Promise.resolve(lines.shift());
      if (ended) return Promise.resolve(null);
      return new Promise((resolve) => waiting.push(resolve));
    },
    close() {
      rl.close();
    },
  };
}

module.exports = { createLineReader };
