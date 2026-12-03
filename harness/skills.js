/**
 * Skills: instructions kept on disk and loaded only when they are needed.
 *
 * A skill is a folder with a SKILL.md inside it:
 *
 *   skills/project-stats/SKILL.md
 *   skills/project-stats/scripts/stats.py
 *
 * SKILL.md starts with a header between two --- lines, then the instructions:
 *
 *   ---
 *   name: project-stats
 *   description: Counts the files and lines in the project.
 *   ---
 *   Run `python scripts/stats.py` and report the totals.
 *
 * Why not simply put all of this in the system prompt? Because the system
 * prompt is sent with every single request. Ten skills of 200 lines each
 * would be 2,000 lines of instructions paid for on every call, most of them
 * irrelevant to the task in hand - and a model given that much text follows
 * all of it worse. So the model is shown only a one-line description of each
 * skill, and the full instructions arrive when a skill is actually chosen.
 */

const fs = require("fs");
const path = require("path");

/** Where skills live, relative to the working directory. */
const SKILLS_DIR = "skills";

/**
 * Find the skills in the project.
 *
 * Returns a Map from skill name to { name, description, dir, body }, in
 * alphabetical order so that /help and the system prompt are stable between
 * runs.
 *
 * A missing skills/ folder is not an error - most projects have none - so
 * this returns an empty Map rather than throwing. The same goes for a folder
 * with no SKILL.md in it, or a SKILL.md that cannot be read: one broken skill
 * must not stop the harness from starting.
 */
function discoverSkills(root = process.cwd()) {
  const skills = new Map();
  const base = path.resolve(root, SKILLS_DIR);

  let entries;
  try {
    entries = fs.readdirSync(base, { withFileTypes: true });
  } catch {
    return skills; // no skills/ folder
  }

  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;

    const file = path.join(base, entry.name, "SKILL.md");
    let raw;
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch {
      continue; // a folder without a SKILL.md is not a skill
    }

    const { meta, body } = parseFrontmatter(raw);

    // The frontmatter name wins, but the folder name is a sensible fallback:
    // a skill with no header is still usable.
    const name = meta.name || entry.name;

    skills.set(name, {
      name,
      description: meta.description || "(no description)",
      // Kept with forward slashes: this path is given to the model, and it
      // ends up inside shell commands where backslashes would break.
      dir: SKILLS_DIR + "/" + entry.name,
      body,
    });
  }

  return skills;
}

/**
 * Split a SKILL.md into its header fields and its body.
 *
 * Only `key: value` lines are understood, which is all the format needs. A
 * file with no header is treated as all body, so a plain Markdown file still
 * works as a skill.
 */
function parseFrontmatter(text) {
  const match = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(text);
  if (!match) return { meta: {}, body: text.trim() };

  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    meta[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }

  return { meta, body: match[2].trim() };
}

/**
 * Turn a skill into the text that is sent to the model.
 *
 * Two things are added to the body:
 *
 * 1. The skill's folder path at the top. A skill may ship scripts, and its
 *    instructions will say to run one; without the folder the model has to
 *    guess where it is, and guesses wrongly.
 * 2. The arguments. $ARGUMENTS is replaced wherever it appears, so a skill
 *    author can place them mid-sentence. When the body has no $ARGUMENTS but
 *    arguments were given, they are appended rather than dropped - silently
 *    discarding what the user typed is the worse failure.
 */
function renderSkill(skill, args = "") {
  const header = "Skill folder: " + skill.dir;

  let body = skill.body;
  if (body.includes("$ARGUMENTS")) {
    body = body.split("$ARGUMENTS").join(args);
  } else if (args) {
    body += "\n\nARGUMENTS: " + args;
  }

  return header + "\n\n" + body;
}

module.exports = { discoverSkills, renderSkill, parseFrontmatter, SKILLS_DIR };
