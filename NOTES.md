# My Coding Harness — design notes

A terminal coding assistant built from scratch in JavaScript: no agent
framework, no SDK, no npm packages. The HTTP calls and the agent loop are
written by hand against Node's built-in `fetch`.

**Status:** phases 0–4 complete. `python3 tests/run.py all` → **52 passed, 0 failed.**

```bash
node harness/index.js -p "what does calc.py do?"   # one prompt, then exit
node harness/index.js                              # interactive session
node harness/index.js --yes -p "fix the tests"     # skip permission prompts
```

## The idea in one paragraph

A language model can only read text and write text. It cannot open a file or
run a program. So the harness sends the conversation plus a menu of tools; the
model replies either with an answer or with "please run `read_file` on
`app.py`"; the harness runs it, appends the result, and sends everything again.
That cycle is the agent loop, and everything else here hangs off it.

## Layout

| File | Lines | Job |
|---|---|---|
| `index.js` | 125 | wiring: parse flags, build the context, pick a mode |
| `agent.js` | 74 | the agent loop |
| `api.js` | 225 | HTTP, retries, error types, response unwrapping |
| `tools.js` | 489 | the four tools, the permission gate, truncation |
| `skills.js` | 131 | finding and rendering `SKILL.md` |
| `commands.js` | 85 | slash commands, shared by both modes |
| `chat.js` | 77 | the multi-turn session |
| `permissions.js` | 65 | the approval prompt |
| `prompt.js` | 74 | the system prompt |
| `input.js` | 62 | one line-at-a-time stdin reader |
| `config.js` | 62 | settings from env and `.env` |
| `cli.js` | 78 | flag parsing, stderr diagnostics |
| `util.js` | 26 | `sleep`, `shorten` |

Dependencies run one way — `index → agent/chat → tools → skills/util` — with
no cycles, so `api.js` knows nothing about the CLI.

## Decisions worth defending

**Errors are return values, not exceptions.** `runTool` never throws. A
missing file comes back as `"Error: read_file failed: file not found:
notes.txt"`, and the model reads it and tries something else. A thrown
exception would end the task and teach the model nothing. This is the single
most important decision in the project.

**One `try`/`catch`, in `main()`.** Every failure path funnels through one
place that prints a message and sets an exit code. "Never show the user a
stack trace" became a property of the structure rather than a rule to remember
at each new call site.

**The permission gate lives in `runTool`, not in each tool.** One place every
call passes through. A new dangerous tool is guarded by declaring
`needsPermission: true` and *cannot* forget to ask.

**EOF means no.** If nobody is there to answer, the action is denied.
Approving by default would let the harness do anything unattended from a
script. Only `y` and `yes` mean yes — for an irreversible action an ambiguous
answer must fall on the safe side.

**A denial is a result, not a failure.** The tool returns `"Denied: ..."` and
the loop continues, so the model can offer the code instead of writing it.

**Tool schemas are generated from the objects that execute the calls.** A tool
cannot be advertised to the model without being runnable, or renamed in one
place and not the other.

**Skills are listed by description only.** The system prompt ships with every
request, so ten skills of 200 lines would be 2,000 lines paid for on every
call — and a model given that much instruction follows all of it worse. Names
and one-liners up front; the body arrives when a skill is actually chosen.

**`MAX_STEPS = 20`.** A model handed an error it cannot act on will ask for
the same tool forever. The contract fails a harness that sends more than 50
requests for one task. Hitting the ceiling returns a sentence rather than
throwing, so in chat mode a runaway task does not kill the session.

**One stdin reader, shared.** Two places need a line and they take turns: the
chat loop asking for the next message, and the permission prompt asking
`y/n`. A second `readline` interface on the same stdin would lose lines. The
reader queues arrived lines and waiting callers and matches them up — which is
what makes "the answer to a permission question is the next line of stdin"
true in both modes.

**stdout is only ever the model's answer.** Token counts, tool traces,
permission questions and the `>` prompt all go to stderr, so
`node harness/index.js -p "..." > out.txt` captures the reply and nothing else.

## Things the tests do not catch

Found by probing by hand, and worth knowing:

- **`fetch` does not reject on 4xx/5xx.** A 401 is a successful exchange as
  far as `fetch` is concerned. Without an explicit `response.ok` check the
  harness walked into `data.choices[0]` on an error body and died with a
  TypeError. Python's `urllib` raises for us; JS does not.
- **Node hides the real network error in `e.cause`.** Level 0 is always a
  useless `"fetch failed"`; `ECONNREFUSED` / `ENOTFOUND` sit one level down.
- **`EISDIR` carries no `error.path`.** `ENOENT` is raised by `open()` and has
  the path; `EISDIR` comes later from `read()` and has nothing, which printed
  a blank filename until the requested path was passed in as a fallback.
- **Killing the shell is not enough.** `run_command` starts the child
  detached and kills the whole process group on timeout, or
  `sh -c "python server.py"` leaves a grandchild running.
- **`arguments` must stay a JSON string** when the assistant message is echoed
  back. Rebuilding that message field by field turns it into an object and the
  API answers 400. Pushing the original object makes that impossible.

## Not built

Phase 5 (subagents, `AGENTS.md`, compaction) is out of scope here. The
groundwork is in place: `context` is threaded to the tools rather than reached
for globally, so a subagent could be handed a different one, and
`systemPrompt()` is a function precisely so more can be appended to it.

`read_file` resolves paths against the working directory but does not refuse
to escape it — a deliberate omission, noted rather than overlooked.
