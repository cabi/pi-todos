# Changelog

## 1.4.1 (2027-01-01)

Housekeeping after 1.4.0 — no behavior change, no agent-facing text
change:

- **The test suite removes its temp directories after a run.** It used
  to leave five `mkdtemp` directories per run behind in `/tmp` (about a
  hundred had piled up here). They are now tracked and removed in an exit
  handler, on the success path and on an uncaught failure alike.
- **Docs.** The copyright lines read 2026–2027, and NOTICE.md states the
  real garbage-collection figure — todos closed more than 7 days (the
  `gcDays` default), not 30.

Still 118 tests, all passing against pi 1.12.0.

## 1.4.0 (2027-01-01)

Adopts the extension API surface pi gained between 1.5 and 1.11. Older pi
ignores the new fields; on current pi the extension now shows its state
and keeps the agent informed:

- **Open-todo roster before every run.** `before_agent_start` returns a
  `todo-status` message with the open todos of the `list` view whenever
  they are news to the agent: at the start of a session, after `/todos`
  or another session changed the list. The agent's own `todo` calls are
  not news (recorded on `tool_result`), so an unchanged roster is never
  repeated and an empty one tells nothing. Previously the agent only
  heard about open todos after compaction — a fresh or forked session had
  to call the tool first. `session_compact` keeps re-injecting, now from
  the same builder (`buildTodoRoster`), so its scope is the `list` view
  too.
- **Footer line.** `ctx.ui.setStatus("todos", …)` shows the open work as
  `todos: 2 open · 1 in progress` and clears when nothing is open;
  refreshed on session start, after every todo tool result (nested calls
  included) and after `/todos` changed something. A no-op in print mode.
- **Blocked status for `/todos`.** Both dialogs report
  `blocked: { kind: "question" }` (OSC 7501), so terminal companions can
  tell a waiting question from an idle prompt. Needs pi ≥ 1.5.1 for both
  dialogs; older pi ignores the option.
- **`destructiveHint` annotation.** The tool declares
  `annotations: { destructiveHint: true }` — `delete` removes files,
  `update` overwrites them. A hint for permission extensions, which
  decide what to confirm; pi core only forwards it and nothing is
  prompted by default.
- **TypeScript as a devDependency,** so `npm test` runs the type check
  out of the box (`typescript` ^5.9; `package-lock.json` is tracked).
  `TSC_BIN` still overrides the binary.
- 118 tests (mock-pi harness), the TUI probe, and print-mode and
  interactive runs against pi 1.12.0 are all green.

## 1.3.2 (2027-01-01)

- **Verified against pi 1.12.0** (newest release; 1.8.0 was the last
  checked). 1.12.0 changes nothing extension-facing over 1.11.0, and every
  breaking change in 1.5.0 → 1.10.0 (`render()` returning
  `readonly string[]`, TypeBox-based argument validation,
  `getShellConfig()`, `SessionManager.open`, removed telemetry settings,
  codemode `reachesTools`) passes this extension by; an `@deprecated`
  audit of the 1.12.0 type surface finds nothing it uses. Loaded through
  pi's own extension loader, the `todo` tool, `/todos` and the
  `session_start` / `session_compact` handlers register cleanly in
  headless and interactive runs.
- **Tool results carry structured data.** The `todo` tool declares an
  `outputSchema`, and successful calls return the same
  `{ action, todo?, todos?, promoted?, currentSessionId? }` object as
  `details` and `structuredContent`, so codemode scripts and extensions
  calling it through `ctx.executeTool` get data instead of prose (pi ≥
  0.99.0; `api("todo")` shows the shape). A failed call (unknown id,
  closed todo, missing title, lock held elsewhere) is an error result
  (`isError: true`, no structured data): the transcript shows it as one,
  and a script's `await tools.todo(…)` rejects with the message the agent
  reads.
- **README and glossary catch up.** The tool is `todo` (the README said
  `todos`); `description` → `body` in the create/update examples; `claim`
  with `force: true` takes over another session's todo; `close` /
  `reopen` are aliases normalized before validation; `gcDays` defaults to
  7 (not 30); the write lock lives at `.pi/todos/<id>.lock`; `pi -p` for
  headless runs.
- 100 unit tests (18 new: the result contract above), all passing against
  pi 1.12.0.

## 1.3.1 (2026-12-06)

- **Verified against pi 1.8.0** (newest release; 1.6.0 was the last checked).
  Nothing in 1.6.1 → 1.8.0 touches the surfaces this extension uses: the
  breaking changes (Windows Git Bash `commandTransport`, the
  `SessionManager.open` sessionDir default, telemetry and
  `showCacheMissNotices` removal) and the additions (`blockedKind`,
  `pi.appendUsage`) all pass it by. Loaded through pi's own extension loader,
  the `todo` tool, the `/todos` command and the `session_start` /
  `session_compact` handlers register without errors or warnings.
- **Two `mutateTodo` callbacks now declare their return type.** The
  `updateTodoStatus` and `update`-action callbacks mutate in place and return
  nothing; they now say so (`(t): undefined => { … }`) so they satisfy the
  callback contract (`TodoError | NO_WRITE | undefined`) under strict
  TypeScript 5.x too — `tsc` 5.9 rejects the inferred `void` where tsgo 7.0
  accepts it. Type-level only; no behavior change.
- No agent-facing text changes; still 82 tests, all passing against pi 1.8.0.

## 1.3.0 (2026-11-21)

- **Adapted to pi 1.6.** `Component.render()` now returns `readonly string[]`
  (#9549): the detail overlay's `render` and the `/todos` command's inline
  component types declare the readonly array. Nothing ever mutated render
  output, so behavior is unchanged.
- **The expand hint follows pi's keybindings.** `renderResult` now uses the
  injected `context.keyHint()` instead of the `keyHint` import from
  pi-coding-agent, so the "(… to expand)" hint reflects the user's configured
  keybindings rather than the extension's own copy (pi 1.5 recommendation).
- **typecheck now mirrors pi's runtime view of pi-ai.** pi's extension loader
  aliases `@earendil-works/pi-ai` to an extension view whose `StringEnum` is
  built with TypeBox; `scripts/typecheck.mjs` reproduces that alias in its
  generated tsconfig, so `Static<TodoParams>` resolves the action union exactly
  as pi executes it (against the published package, `params.action` would
  infer as `unknown`). Releases without the view (pi < 1.6) fall back to the
  plain package.
- No agent-facing text changes; still 82 tests, all passing against pi 1.6.0.
## 1.2.2 (2026-10-25)

- **One door for the store** — `readStore` is now the only place the todo
  directory is walked and front matter decoded into records. Garbage collection
  reads through it instead of running its own `readdir` + `readFile` +
  `parseFrontMatter` loop, so GC and listing can no longer disagree about
  whether a file exists, parses, or is closed. Promotion, the id-error roster,
  the compaction re-injection and the `/todos` command read through it too.
- **Bodies stop leaking into tool details** — `frontMatterOf` projects a record
  down to its front matter at the boundaries that must stay lean (`list` /
  `list-all` details, compaction re-injection). A todo body now reaches exactly
  one consumer: `get`.
- No agent-facing text changes; `todos.ts` shrinks by 34 lines. Five new tests
  cover the door — an unreadable entry is skipped rather than fatal, listing and
  GC skip the same entry, details carry no body, and bodies still reach single
  reads. 82 tests total.

## 1.2.1 (2026-10-25)

- **One closed-knower** — `status` is now the closed union
  `open | in_progress | closed` and `isTodoClosed` is a plain equality, so the
  question "is this todo closed?" is type-checked instead of conventional. One
  `STATUS_ALIASES` table serves both edges: `toTodoStatus` canonicalizes
  everything read off disk inside `parseFrontMatter` (list, parse, garbage
  collection), and the same table normalizes agent input before schema
  validation. `getTodoStatus` and its duplicate alias table are gone; the 15
  raw `isTodoClosed` call sites were corrected by typing the field, without
  being touched.
- **Behaviour change, deliberate**: todos whose files spell closed as
  `completed`, `finished`, `cancelled`, `complete`, `done` (and open as
  `pending`/`new`/`created`) are now genuinely closed everywhere. Previously
  they rendered as `[closed]` yet sorted as open, were auto-promoted to
  `in_progress` by v7, accepted claims, and could never be garbage collected.
- **Migration notes** — unrecognized status spellings read as `open` and are
  rewritten in canonical form on the next mutation (one-time on-disk heal).
  Legacy closed todos become garbage-collectible, aged from `created_at` when
  `closed_at` is absent, so the first `session_start` after upgrading may
  remove old completed todos that were previously immortal.
- Tests: new `#11 legacy statuses` section (9 checks) covering listing,
  claim refusal, promotion skip, write-back canonicalization, the unknown-status
  heal, and GC of a legacy closed todo; 77 tests total.

## 1.2.0 (2026-10-25)

- **Action gate** — the `todo` tool's nine cases now flow through a deep
  action gate instead of per-case ceremony: `resolveTodoId` (id present,
  well-formed, file exists), `mutateTodo` (lock, stamp, write — the mutation
  protocol can no longer be done wrong by a caller), and `toolAnswer`
  (uniform success results). `buildTodoIdError` call sites drop from 16 to 3;
  the file shrinks by ~90 lines while gaining the structure.
- **Errors as values** — a `TodoError` value (`kind` + payload, no prose)
  flows from every failure site; two renderers own all wording: the agent
  tool channel keeps the byte-identical living-error text, the TUI renders
  one short line. Fixes a shipped bug where the TUI showed `Error: Error: …`
  twice, and a latent one where TUI error notifications were dead code
  (`"error" in` never matched) — release/delete/close failures now surface.
- **Strict typecheck against pi 1.4.0** — `npm run typecheck` compiles
  `todos.ts` with `--strict --noEmit` against the installed pi release; it is
  chained into `npm test`, and the test harness resolves the newest installed
  release instead of pinning one. pi 1.4.0's `KeybindingsManager` is adapted
  to the components' matcher shape at the boundary.
- **GLOSSARY.md** — settles the domain and architecture vocabulary (todo
  store, front matter, living error, promotion, assignment, action gate).
- Dead code dropped: `listTodosSync`, `displayId`, no-op `invalidate`
  overrides.

## 1.1.0 (2026-10-19)

- **Living id errors** — every invalid or unknown todo id now returns a
  self-recovering error instead of a bare `Invalid todo id. Expected
  TODO-<hex>.`: the diagnosis says *why* the id failed (length or bad
  characters), a "Did you mean" section suggests near-miss todos (edit
  distance ≤ 2 — catches dropped, mistyped, or transposed characters) with
  id, status, and title inline, and a roster of open todos plus the
  `todo list` / `todo list-all` recovery hint is always appended when no
  near match exists. Suggestions are never applied automatically; mutations
  still require the model to re-run with the exact id.

## 1.0.0 (2026-10-18)

Derived from the `todos` extension by Armin Ronacher
([mitsuhiko/agent-stuff](https://github.com/mitsuhiko/agent-stuff)), Apache-2.0 —
see [NOTICE.md](NOTICE.md) for the change list relative to upstream.

First public release. Version 1.0.0 bundles the seventh generation of an
extension that was developed measurement-first: every feature below was added
in response to a observed failure mode in benchmark runs, and the full
v1 → v7 progression is documented in [docs/BENCHMARK.md](docs/BENCHMARK.md).

- **File-backed todos** — one Markdown file per todo in `.pi/todos/`, with
  JSON header (id, title, tags, status, timestamps, assignment). State survives
  process crashes, session restarts, and context compaction; it is readable
  and editable by humans and other tools.
- **Todo tool** (`todos`) — create / update / list / get / append / close /
  claim / release with a compact one-line result format (~230 tokens of tool
  text per request; 23% leaner than the pre-lean generations).
- **Lean-by-design prompt surface** — salient description, `promptSnippet`
  and a "3+ steps" trigger guideline; measured 3/3 voluntary model adoption
  with zero false positives on single-step tasks (short and compacted).
- **Compaction re-injection** — on `session_compact`, open todos are
  re-injected into context as a one-line reminder; silent when the list is
  empty or fully closed.
- **Session assignment** — todos claimed by a session are skipped by other
  sessions (multi-agent safe); `claim`/`release` manage ownership.
- **Pid-based locking with steal semantics** — concurrent writers hold a
  lock file; locks held by dead processes are stolen automatically, live but
  stale locks can be stolen interactively (never silently in headless mode).
- **Garbage collection** — todos closed more than 30 days ago (by
  `closed_at`, falling back to `created_at` for legacy files) are deleted on
  session start.
- **Auto-promotion (v7)** — when a todo is closed and no open todo is
  `in_progress`, the earliest open todo is promoted automatically under lock;
  parallel closes in one turn are single-flighted so exactly one promotion
  fires per batch. Measured: +52% relative ever-in-progress coverage, zero
  prompt-text cost, best-in-field judge `todoUsage` score.
- **`/todos` command** — interactive TUI browser (filtered views, status
  changes) for interactive sessions.
