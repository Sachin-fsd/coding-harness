/**
 * Settings: where they come from and how they are checked.
 *
 * Precedence is environment first, .env second (contract section 2). The test
 * runner points LLM_BASE_URL at its own fake server by setting the variable,
 * so a .env left over from a real run must never win over it.
 */

const fs = require("fs");
const path = require("path");

/**
 * Tiny .env loader: reads KEY=VALUE lines into process.env.
 *
 * IMPORTANT: it never overwrites a variable that is already set. The test
 * runner sets LLM_BASE_URL etc. to point at a fake server, and your .env
 * must not override that.
 */
function loadDotenv(file) {
  if (!fs.existsSync(file)) return;
  for (let line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    line = line.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const i = line.indexOf("=");
    const key = line.slice(0, i).trim();
    const value = line.slice(i + 1).trim().replace(/^["']|["']$/g, "");
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

/**
 * Load the .env files and return the model settings, or throw if any
 * required one is missing.
 *
 * Two locations are tried: the current folder first, then the repo root next
 * to this file. The harness is meant to be run from inside whatever project
 * the user is working on, so the key should not have to be copied into every
 * one of them.
 */
function loadConfig() {
  loadDotenv(".env");
  loadDotenv(path.join(__dirname, "..", ".env"));

  const config = {
    baseUrl: process.env.LLM_BASE_URL || "",
    apiKey: process.env.LLM_API_KEY || "",
    model: process.env.LLM_MODEL || "",
  };

  // The API key is deliberately not required: a local Ollama server ignores
  // it, and failing there would block the one setup that needs no signup.
  const missing = [];
  if (!config.baseUrl) missing.push("LLM_BASE_URL");
  if (!config.model) missing.push("LLM_MODEL");
  if (missing.length) {
    throw new Error("please set " + missing.join(" and ") + " (see .env.example)");
  }

  return config;
}

module.exports = { loadDotenv, loadConfig };
