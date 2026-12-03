/**
 * Asking the user before anything irreversible.
 *
 * The harness runs commands and writes files that an AI wrote. Models make
 * mistakes, and a wrong `rm -rf` or an overwrite of the wrong file cannot be
 * undone. So the tools that can change the world ask first, and the ones that
 * cannot are always allowed:
 *
 *   read_file      cannot change anything    never asks
 *   write_file     can destroy your work     asks
 *   run_command    can do anything at all    asks
 *
 * A denial is not an error. The tool returns "Denied: ..." and the agent loop
 * carries on, so the model can change its plan - print the code instead of
 * writing it, or explain what it wanted to run.
 */

/**
 * Build the function the tools call to ask for approval.
 *
 * It is created once per run with the reader and the --yes flag baked in, so
 * no tool needs to know where the answer comes from. That is also what lets
 * one-shot mode and chat mode share the same prompt: both hand over the same
 * line reader.
 *
 * @param options.autoApprove  --yes was given: allow everything, ask nothing
 * @param options.reader       the shared stdin line reader
 * @returns {(description: string) => Promise<boolean>}
 */
function createApprover({ autoApprove = false, reader } = {}) {
  return async function approve(description) {
    if (autoApprove) return true;

    // The question goes to stderr with the rest of the diagnostics, so that
    // a piped stdout still contains only the model's answer.
    process.stderr.write("\n" + description + "\n");
    process.stderr.write("Allow this? [y/N] ");

    const line = reader ? await reader.nextLine() : null;

    // No answer available - stdin is closed, or nobody is there. The safe
    // reading of silence is "no": approving by default would mean a harness
    // run from a script could do anything unattended.
    if (line === null) {
      process.stderr.write("\n(no answer available - treating as no)\n");
      return false;
    }

    const answer = line.trim().toLowerCase();
    const allowed = answer === "y" || answer === "yes";

    // Only "y" and "yes" mean yes. Everything else, including a bare Enter
    // or a typo, means no: with an irreversible action, an ambiguous answer
    // must fall on the safe side.
    process.stderr.write(allowed ? "(allowed)\n" : "(denied)\n");
    return allowed;
  };
}

/** An approver that allows everything, for code paths with no user to ask. */
function allowAll() {
  return async () => true;
}

module.exports = { createApprover, allowAll };
