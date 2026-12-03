/**
 * Small helpers with no dependencies of their own.
 *
 * These live apart from the modules that use them because more than one will
 * need them: sleep is used by the retry logic, and the text shortening that
 * trims error bodies today is the same thing tool output needs in phase 3.
 */

/** Pause for a number of milliseconds. */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Squash text onto one short line, for printing inside an error message.
 *
 * Needed because a base URL that points at a web page instead of an API
 * answers with a whole minified HTML document, and dumping 500 characters of
 * it buries the one part the user needs: the status code at the front.
 */
function shorten(text, limit = 200) {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > limit ? oneLine.slice(0, limit) + "..." : oneLine;
}

module.exports = { sleep, shorten };
