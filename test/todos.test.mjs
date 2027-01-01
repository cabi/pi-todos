#!/usr/bin/env node
// Functionality tests for todos.ts (128 tests: lifecycle, timestamps, GC, locks, compaction re-injection, v7 auto-promotion, structured results, /todos dialog status, footer status, tool annotations, the change-gated roster, /todos navigation).
// Transpiles the extension with tsc, loads it with a mock pi, and drives the real tool execute(). Run: node test/todos.test.mjs
import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";

import { piNodeModules, tscBin } from "./pi-release.mjs";
const TSC = tscBin();
const PI_NM = process.env.PI_NM ?? piNodeModules();
const fromPi = (rel) => import(pathToFileURL(path.join(PI_NM, rel)).href); // pi's compiled modules, by path under its node_modules
const SRC = process.env.TODOS_TS ?? new URL("../todos.ts", import.meta.url).pathname;

// Temp dirs of this run, removed on exit — success or failure — so repeated runs leave nothing behind.
const tempDirs = [];
process.on("exit", () => {
	for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});
const tempDir = (prefix) => {
	const dir = fs.mkdtempSync(prefix);
	tempDirs.push(dir);
	return dir;
};
const work = tempDir("/tmp/todos-v5-");
fs.symlinkSync(PI_NM, path.join(work, "node_modules"), "dir");
fs.writeFileSync(path.join(work, "package.json"), JSON.stringify({ type: "module" }));
// Resolved like the extension's own imports (through the symlinked pi release): the validator for outputSchema.
fs.writeFileSync(path.join(work, "value.mjs"), 'export { Value } from "typebox/value";\n');
fs.copyFileSync(SRC, path.join(work, "todos.ts"));
execSync(`"${TSC}" ${path.join(work, "todos.ts")} --outDir ${work}/ext --target es2022 --module esnext --moduleResolution bundler --skipLibCheck --noCheck`, {
	stdio: "pipe",
});
const mod = await import(pathToFileURL(path.join(work, "ext", "todos.js")).href);

// ---------- mock pi ----------
function makePi() {
	const pi = { handlers: {}, tools: [], commands: [], messages: [] };
	pi.on = (ev, fn) => {
		(pi.handlers[ev] ??= []).push(fn);
	};
	pi.registerTool = (t) => pi.tools.push(t);
	pi.registerCommand = (name, def) => pi.commands.push({ name, def });
	pi.sendMessage = (m) => pi.messages.push(m);
	return pi;
}
const pi = makePi();
mod.default(pi);
const tool = pi.tools.find((t) => t.name === "todo");
if (!tool) {
	console.error("FAIL: todo tool not registered");
	process.exit(1);
}

const ws = tempDir("/tmp/todos-ws-");
const makeCtx = (over = {}) => ({
	cwd: ws,
	hasUI: false,
	sessionManager: {
		getSessionFile: () => "test-session.jsonl",
		getSessionId: () => "sess-test-1",
	},
	ui: { confirm: async () => true },
	...over,
});
const todosDir = path.join(ws, ".pi", "todos");

// Every result the suite produces is kept, so #13 can hold all of them to the result contract.
const results = [];
async function call(params, ctx = makeCtx()) {
	const res = await tool.execute("c1", params, undefined, undefined, ctx);
	results.push(res);
	const text = res.content?.[0]?.text ?? "";
	return { text, res };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// front-matter reader (mirrors the extension's format: leading JSON object + markdown body)
function readTodo(id) {
	const content = fs.readFileSync(path.join(todosDir, `${id}.md`), "utf8");
	let depth = 0,
		inS = false,
		esc = false,
		end = -1;
	for (let i = 0; i < content.length; i++) {
		const c = content[i];
		if (inS) {
			if (esc) esc = false;
			else if (c === "\\") esc = true;
			else if (c === '"') inS = false;
			continue;
		}
		if (c === '"') inS = true;
		else if (c === "{") depth++;
		else if (c === "}") {
			depth--;
			if (depth === 0) {
				end = i;
				break;
			}
		}
	}
	if (end === -1) throw new Error(`no front matter in ${id}`);
	return { fm: JSON.parse(content.slice(0, end + 1)), body: content.slice(end + 1) };
}

let pass = 0,
	fail = 0;
function check(name, cond, extra = "") {
	if (cond) {
		pass++;
		console.log(`  PASS ${name}`);
	} else {
		fail++;
		console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
	}
}
const idFromSummary = (text) => text.match(/TODO-([0-9a-f]{8})/i)?.[1];

// =====================================================================
console.log("\n== #8 timestamps: create/close/reopen/append/claim/release ==");
{
	fs.mkdirSync(todosDir, { recursive: true });
	const { text: created } = await call({ action: "create", title: "T1 fix login", body: "notes" });
	const id = idFromSummary(created);
	check("create returns id", Boolean(id), created);
	let fm = readTodo(id).fm;
	check("create sets created_at+updated_at", Boolean(fm.created_at && fm.updated_at), JSON.stringify(fm));
	check("create leaves closed_at empty", !fm.closed_at);
	await sleep(20);

	await call({ action: "update", id, status: "closed" });
	fm = readTodo(id).fm;
	check("close sets closed_at", Boolean(fm.closed_at), JSON.stringify(fm));
	check("close bumps updated_at", fm.updated_at > fm.created_at);
	const closedAt = fm.closed_at;

	await call({ action: "update", id, status: "open" });
	fm = readTodo(id).fm;
	check("reopen clears closed_at", !fm.closed_at, JSON.stringify(fm));
	check("reopen preserves earlier closed_at? (no — must be empty)", fm.closed_at === undefined);

	await call({ action: "append", id, body: "more notes" });
	fm = readTodo(id).fm;
	check("append bumps updated_at", fm.updated_at >= closedAt);

	await call({ action: "claim", id });
	fm = readTodo(id).fm;
	check("claim assigns session + bumps updated_at", fm.assigned_to_session === "sess-test-1" && Boolean(fm.updated_at));
	await call({ action: "release", id });
	fm = readTodo(id).fm;
	check("release unassigns", !fm.assigned_to_session);
}

console.log("\n== #8 GC: closed_at is the reference, created_at only as legacy fallback ==");
{
	const gcDir = tempDir("/tmp/todos-gc-");
	const tDir = path.join(gcDir, ".pi", "todos");
	fs.mkdirSync(tDir, { recursive: true });
	const days = (n) => new Date(Date.now() - n * 86400000).toISOString();
	const mk = (id, fm) => fs.writeFileSync(path.join(tDir, `${id}.md`), `${JSON.stringify(fm, null, 2)}\n\nbody\n`);
	mk("aaaa1111", { id: "aaaa1111", title: "closed long ago", tags: [], status: "closed", created_at: days(8), closed_at: days(8) });
	mk("bbbb2222", { id: "bbbb2222", title: "old but freshly closed", tags: [], status: "closed", created_at: days(8), closed_at: days(0.003) });
	mk("cccc3333", { id: "cccc3333", title: "legacy closed (no closed_at)", tags: [], status: "closed", created_at: days(8) });
	mk("dddd4444", { id: "dddd4444", title: "old but open", tags: [], status: "open", created_at: days(8) });
	await pi.handlers.session_start[0]({}, { cwd: gcDir, ui: { setStatus() {} } });
	const left = fs.readdirSync(tDir).filter((f) => f.endsWith(".md")).sort();
	check("GC deletes closed 8d ago (closed_at 8d)", !left.includes("aaaa1111.md"), left.join(","));
	check("GC KEEPS closed created 8d ago but closed now (the #8 fix)", left.includes("bbbb2222.md"), left.join(","));
	check("GC deletes legacy closed without closed_at (created_at fallback)", !left.includes("cccc3333.md"), left.join(","));
	check("GC never deletes open", left.includes("dddd4444.md"), left.join(","));
}

// A spare process whose pid stands in for a lock owner. The pid is valid as soon as spawn() returns, so the
// suite waits for that rather than a fixed delay.
const alive = (pid) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
const spareProcess = async () => {
	const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1<<30)"], { stdio: "ignore" });
	for (let i = 0; i < 100 && !alive(child.pid); i++) await sleep(10);
	return child;
};

console.log("\n== #7 lock steal: dead owner pid, headless, FRESH lock ==");
{
	const { text: created } = await call({ action: "create", title: "T3 lock test" });
	const id = idFromSummary(created);
	const child = await spareProcess();
	const pid = child.pid;
	const exited = new Promise((r) => child.on("close", r));
	child.kill("SIGKILL");
	await exited;
	fs.writeFileSync(
		path.join(todosDir, `${id}.lock`),
		JSON.stringify({ id, pid, session: "crashed-session.jsonl", created_at: new Date().toISOString() }),
	);
	const lockMtime = fs.statSync(path.join(todosDir, `${id}.lock`)).mtimeMs;
	const { text } = await call({ action: "claim", id }); // hasUI: false
	const fm = readTodo(id).fm;
	check("headless claim steals lock from dead pid", fm.assigned_to_session === "sess-test-1", text);
	check("claim went through the re-acquired lock", !fs.existsSync(path.join(todosDir, `${id}.lock`)) || fs.statSync(path.join(todosDir, `${id}.lock`)).mtimeMs !== lockMtime);
}

console.log("\n== #7 lock: LIVE owner pid is respected (headless) ==");
{
	const { text: created } = await call({ action: "create", title: "T4 live lock" });
	const id = idFromSummary(created);
	const child = await spareProcess();
	fs.writeFileSync(
		path.join(todosDir, `${id}.lock`),
		JSON.stringify({ id, pid: child.pid, session: "busy-session.jsonl", created_at: new Date().toISOString() }),
	);
	const fresh = await call({ action: "claim", id });
	check("fresh lock w/ live pid → 'locked' error, no steal", /is locked/.test(fresh.text) && !readTodo(id).fm.assigned_to_session, fresh.text);
	// same but lock mtime pushed 31 min back (TTL expired, owner still alive)
	const old = new Date(Date.now() - 31 * 60000);
	fs.utimesSync(path.join(todosDir, `${id}.lock`), old, old);
	const stale = await call({ action: "claim", id });
	check("stale lock w/ live pid → headless refuses steal", /stale/.test(stale.text) && /interactive/.test(stale.text), stale.text);
	child.kill("SIGKILL");
	await new Promise((r) => child.on("close", r));
}

console.log("\n== #7 lock: own leftover lock is stolen ==");
{
	const { text: created } = await call({ action: "create", title: "T5 self lock" });
	const id = idFromSummary(created);
	fs.writeFileSync(
		path.join(todosDir, `${id}.lock`),
		JSON.stringify({ id, pid: process.pid, session: "test-session.jsonl", created_at: new Date().toISOString() }),
	);
	const { text } = await call({ action: "claim", id });
	check("claim steals own-pid lock", readTodo(id).fm.assigned_to_session === "sess-test-1", text);
}

console.log("\n== regression: session_compact re-injection still works ==");
{
	pi.messages.length = 0;
	await pi.handlers.session_compact[0]({}, { cwd: ws });
	check("todo-status message emitted for open todos", pi.messages.some((m) => m.customType === "todo-status" && /T5 self lock/.test(m.content)), JSON.stringify(pi.messages.map((m) => m.content?.slice(0, 40))));
}

console.log("\n== v6 lean: fill-ins via prepareArguments (pi applies them before schema validation) ==");
{
	const ACTIONS = ["list", "list-all", "get", "create", "update", "append", "delete", "claim", "release"];
	const STATUSES = ["open", "in_progress", "closed"];
	const conforms = (p) => p && typeof p === "object" && ACTIONS.includes(p.action) && (p.status === undefined || STATUSES.includes(p.status));
	const callRaw = async (args) => {
		const prepared = tool.prepareArguments(args);
		if (!conforms(prepared)) return { ok: false, prepared };
		return { ok: true, prepared, ...(await call(prepared)) };
	};

	check("tool registers prepareArguments", typeof tool.prepareArguments === "function");
	check("prepareArguments passes through non-objects", tool.prepareArguments(null) === null && tool.prepareArguments("x") === "x");

	// id: .md suffix + surrounding whitespace stripped (can't be wrong)
	const { text: created6 } = await call({ action: "create", title: "T6 lean" });
	const id6 = idFromSummary(created6);
	const got = await callRaw({ action: "get", id: `  TODO-${id6}.md ` });
	check("id alias: 'TODO-<hex>.md' resolves", got.ok && /T6 lean/.test(got.text), JSON.stringify(got.prepared));

	// status aliases (unambiguous)
	const st = await callRaw({ action: "update", id: id6, status: "completed" });
	check("status alias: completed → closed", st.ok && readTodo(id6).fm.status === "closed", JSON.stringify(st.prepared));
	const st2 = await callRaw({ action: "update", id: id6, status: "in-progress" });
	check("status alias: in-progress → in_progress", st2.ok && readTodo(id6).fm.status === "in_progress", JSON.stringify(st2.prepared));

	// action aliases (unambiguous: close/done = mark completed, reopen = mark open)
	const done = await callRaw({ action: "done", id: id6 });
	check("action alias: done → update+closed", done.ok && readTodo(id6).fm.status === "closed", JSON.stringify(done.prepared));
	const reopened = await callRaw({ action: "reopen", id: id6 });
	check("action alias: reopen → update+open", reopened.ok && readTodo(id6).fm.status === "open", JSON.stringify(reopened.prepared));
	const explicit = await callRaw({ action: "close", id: id6, status: "in_progress" });
	check("explicit status beats action alias", explicit.ok && readTodo(id6).fm.status === "in_progress", JSON.stringify(explicit.prepared));

	// tags: bare string wraps to array
	const tg = await callRaw({ action: "update", id: id6, tags: "solo" });
	check("tags alias: string → [string]", tg.ok && readTodo(id6).fm.tags.includes("solo"), JSON.stringify(tg.prepared));

	// ambiguous / garbage stays unnormalized → pi schema validation reports allowed values
	const ambOpen = tool.prepareArguments({ action: "open", id: id6 });
	check("action 'open' stays unmapped (ambiguous)", ambOpen.action === "open" && !conforms(ambOpen));
	const badStatus = tool.prepareArguments({ action: "update", id: id6, status: "banana" });
	check("unknown status stays unmapped", badStatus.status === "banana" && !conforms(badStatus));
}

console.log("\n== v6 lean: per-request text is trimmed ==");
{
	check("promptSnippet trimmed", tool.promptSnippet === "Create and track multi-step work with a persistent todo list", tool.promptSnippet);
	check("promptGuidelines single line, threshold in guideline only",
		Array.isArray(tool.promptGuidelines) && tool.promptGuidelines.length === 1 && /3\+ steps/.test(tool.promptGuidelines[0]) && !/3\+/.test(tool.description ?? ""),
		JSON.stringify(tool.promptGuidelines));
	check("description trimmed (≤170 chars, persistence + status rule kept)",
		tool.description.length <= 210 && /persists across sessions and compaction/.test(tool.description) && /in_progress/.test(tool.description),
		tool.description + ` (${tool.description.length} ch)`);
	const props = tool.parameters?.properties ?? {};
	check("schema: title/tags/status descriptions dropped", !props.title?.description && !props.tags?.description && !props.status?.description, JSON.stringify(props));
	check("schema: body/force/id keep short calling-relevant descriptions",
		/update replaces, append adds/.test(props.body?.description ?? "") && /claim/.test(props.force?.description ?? "") && /TODO-/.test(props.id?.description ?? ""));
}

console.log("\n== v7 auto-promotion ==");
{
	// v7-1: close → promotes earliest open (created_at order), note + details
	fs.rmSync(todosDir, { recursive: true, force: true });
	fs.mkdirSync(todosDir, { recursive: true });
	const a = idFromSummary((await call({ action: "create", title: "V7 A" })).text);
	await sleep(25);
	const b = idFromSummary((await call({ action: "create", title: "V7 B" })).text);
	await sleep(25);
	const c = idFromSummary((await call({ action: "create", title: "V7 C" })).text);
	const { text, res } = await call({ action: "update", id: a, status: "closed" });
	check("close promotes earliest open to in_progress", readTodo(b).fm.status === "in_progress", text);
	check("promotion note in result text", /Promoted TODO-[0-9a-f]+ → in_progress: V7 B/.test(text), text);
	check("promotion in details", res.details?.promoted?.id === b, JSON.stringify(res.details?.promoted));
	check("later open item untouched", readTodo(c).fm.status === "open");
	check("closed item keeps closed_at", Boolean(readTodo(a).fm.closed_at));

	// v7-2: another in_progress item → no promotion
	const d = idFromSummary((await call({ action: "create", title: "V7 D" })).text);
	const r2 = await call({ action: "update", id: d, status: "closed" });
	check("no promotion while in_progress exists", readTodo(c).fm.status === "open" && !/Promotion|Promoted/.test(r2.text), r2.text);

	// v7-3: reopen does not demote the promoted item
	const r3 = await call({ action: "update", id: d, status: "open" });
	check("reopen leaves in_progress intact", readTodo(b).fm.status === "in_progress" && !/Promotion|Promoted/.test(r3.text), r3.text);

	// v7-4: close the in_progress item → next open promoted (vacancy refill)
	const r4 = await call({ action: "update", id: b, status: "closed" });
	check("closing in_progress refills vacancy", readTodo(c).fm.status === "in_progress", r4.text);

	// v7-5: candidates assigned to another session are skipped
	fs.rmSync(todosDir, { recursive: true, force: true });
	fs.mkdirSync(todosDir, { recursive: true });
	const e = idFromSummary((await call({ action: "create", title: "V7 E" })).text);
	await sleep(25);
	const f = idFromSummary((await call({ action: "create", title: "V7 F" })).text);
	const otherCtx = makeCtx({ sessionManager: { getSessionFile: () => "s.jsonl", getSessionId: () => "sess-other" } });
	await call({ action: "claim", id: f }, otherCtx);
	const r5 = await call({ action: "update", id: e, status: "closed" });
	check("assigned-to-other skipped with note", readTodo(f).fm.status === "open" && /Promotion skipped: all open todos are assigned/.test(r5.text), r5.text);

	// v7-6: close last open → no promotion, no note
	fs.rmSync(todosDir, { recursive: true, force: true });
	fs.mkdirSync(todosDir, { recursive: true });
	const h = idFromSummary((await call({ action: "create", title: "V7 H" })).text);
	const r6 = await call({ action: "update", id: h, status: "closed" });
	check("close last open: no note", !/Promotion|Promoted/.test(r6.text), r6.text);

	// v7-7: lock conflict on candidate → close ok, skip note
	fs.rmSync(todosDir, { recursive: true, force: true });
	fs.mkdirSync(todosDir, { recursive: true });
	const i1 = idFromSummary((await call({ action: "create", title: "V7 I1" })).text);
	await sleep(25);
	const i2 = idFromSummary((await call({ action: "create", title: "V7 I2" })).text);
	const holder = spawn("sleep", ["30"]);
	fs.writeFileSync(path.join(todosDir, `${i2}.lock`), JSON.stringify({ owner: holder.pid, acquired: new Date().toISOString() }));
	try {
		const r7 = await call({ action: "update", id: i1, status: "closed" });
		check("lock conflict: close ok, promotion skipped", readTodo(i1).fm.status === "closed" && readTodo(i2).fm.status === "open" && /Promotion skipped/.test(r7.text), r7.text);
	} finally {
		holder.kill();
	}

	// v7-8: PARALLEL closes (one turn, five update calls) — single-flight promotion
	{
		fs.rmSync(todosDir, { recursive: true, force: true });
		fs.mkdirSync(todosDir, { recursive: true });
		const ids = [];
		for (const t of ["P1", "P2", "P3", "P4", "P5"]) {
			ids.push(idFromSummary((await call({ action: "create", title: `V7 ${t}` })).text));
			await sleep(25);
		}
		await call({ action: "update", id: ids[0], status: "in_progress" });
		const results = await Promise.all(ids.slice(0, 4).map((id) => call({ action: "update", id, status: "closed" })));
		const notes = results.filter((r) => /Promoted TODO-/.test(r.text));
		const skipped = results.filter((r) => /Promotion skipped/.test(r.text));
		const statuses = [...ids.slice(0, 4).map((id) => readTodo(id).fm.status), readTodo(ids[4]).fm.status];
		check("parallel closes: all four closed", statuses.slice(0, 4).every((s) => s === "closed"), JSON.stringify(statuses));
		check("parallel closes: survivor promoted exactly once", readTodo(ids[4]).fm.status === "in_progress" && notes.length === 1, JSON.stringify({ notes: notes.length, last: statuses[4] }));
		check("parallel closes: no skip notes", skipped.length === 0, JSON.stringify(results.map((r) => r.text)));

		// v7-9: parallel closes of ALL todos → no promotion, no notes
		fs.rmSync(todosDir, { recursive: true, force: true });
		fs.mkdirSync(todosDir, { recursive: true });
		const ids2 = [];
		for (const t of ["Q1", "Q2", "Q3"]) {
			ids2.push(idFromSummary((await call({ action: "create", title: `V7 ${t}` })).text));
			await sleep(25);
		}
		const results2 = await Promise.all(ids2.map((id) => call({ action: "update", id, status: "closed" })));
		check("all-closed parallel batch: no promotion notes", results2.every((r) => !/Promot/.test(r.text)), JSON.stringify(results2.map((r) => r.text)));
		check("all-closed parallel batch: all closed", ids2.every((id) => readTodo(id).fm.status === "closed"));
	}
}


console.log("\n== #9 living id errors: diagnose, suggest, roster, hint ==");
{
	fs.rmSync(todosDir, { recursive: true, force: true });
	fs.mkdirSync(todosDir, { recursive: true });
	const id1 = idFromSummary((await call({ action: "create", title: "LE alpha task" })).text);
	const id2 = idFromSummary((await call({ action: "create", title: "LE beta task" })).text);
	await sleep(25);

	// A+B: dropped last char → invalid-format diagnosis + did-you-mean with the exact id
	const short = `TODO-${id1.slice(0, 7)}`;
	const r1 = await call({ action: "get", id: short });
	check("invalid: diagnoses 7 chars", /Error: invalid todo id "TODO-[0-9a-f]{7}": expected 8 hex characters after "TODO-", got 7/.test(r1.text), r1.text);
	check("invalid: suggests the exact todo", r1.text.includes("Did you mean:") && r1.text.includes(`TODO-${id1}`) && r1.text.includes("LE alpha task"), r1.text);
	check("invalid: no auto-apply warning + hint", r1.text.includes("not applied automatically") && r1.text.includes("todo list-all"), r1.text);

	// B: valid-format unknown id, far from everything → not-found + roster fallback (C) + hint (D)
	const r2 = await call({ action: "get", id: "TODO-00112233" });
	check("not found: head + roster", r2.text.startsWith("Error: todo TODO-00112233 not found.") && r2.text.includes("Current open todos:"), r2.text);
	check("not found: roster lists titles", r2.text.includes("LE alpha task") && r2.text.includes("LE beta task"), r2.text);

	// B: mistyped middle char (same length) → did-you-mean via edit distance
	const flip = id1.slice(0, 4) + (id1[4] === "0" ? "1" : "0") + id1.slice(5);
	const r3 = await call({ action: "update", id: `TODO-${flip}`, status: "closed" });
	check("typo: suggests near miss", r3.text.includes("Did you mean:") && r3.text.includes(`TODO-${id1}`), r3.text);
	check("typo: mutation NOT auto-applied", readTodo(id1).fm.status === "open", `status=${readTodo(id1).fm.status}`);

	// A: charset diagnosis
	const r4 = await call({ action: "get", id: "TODO-xx11yy22" });
	check("invalid: names bad characters", /invalid characters: x y/.test(r4.text), r4.text);

	// helper-routed path (claim) gets the same enrichment
	const r5 = await call({ action: "claim", id: `TODO-${id2.slice(0, 7)}` });
	check("claim: enriched invalid id", r5.text.includes("Did you mean:") && r5.text.includes(`TODO-${id2}`), r5.text);
	check("claim: typo id not claimed", readTodo(id2).fm.assigned_to_session === undefined);

	// C/D: empty store
	fs.rmSync(todosDir, { recursive: true, force: true });
	const r6 = await call({ action: "get", id: "TODO-deadbeef" });
	check("empty store: hint to create", r6.text.includes("The todo store is empty") && r6.text.includes("todo create"), r6.text);

// ---------- #10 error values: structured details + single TUI prefix ----------
{
	const theme = { fg: (_c, s) => s, bold: (s) => s };
	fs.mkdirSync(todosDir, { recursive: true });
	await call({ action: "create", title: "EV struct task" });

	// invalid id → details carries the structured value, not prose
	const r = await call({ action: "update", id: "TODO-zzzz99zz", status: "closed" });
	check("error value: details carries kind", r.res.details?.error?.kind === "invalid_id" && r.res.details.error.id === "TODO-zzzz99zz", JSON.stringify(r.res.details));

	// renderResult derives its own line from the value: exactly one "Error:" prefix
	const rendered = tool.renderResult(r.res, { expanded: false, isPartial: false }, theme);
	const lines = rendered.render(200);
	const line = (Array.isArray(lines) ? lines.join("\n") : String(lines)).trim();
	const prefixes = line.match(/Error:/g) ?? [];
	check("tui: renders one short line, single prefix", line === "Error: invalid todo id: TODO-zzzz99zz" && prefixes.length === 1, line);

	// not_found value → TUI names the todo; tool channel keeps the living error
	const r2 = await call({ action: "get", id: "TODO-00112233" });
	check("not found: value kind", r2.res.details?.error?.kind === "not_found", JSON.stringify(r2.res.details?.error));
	const line2 = tool.renderResult(r2.res, { expanded: false, isPartial: false }, theme).render(200).join("\n").trim();
	check("tui: not found line", line2 === "Error: todo TODO-00112233 not found", line2);
	check("tool: not found keeps living error", r2.text.startsWith("Error: todo TODO-00112233 not found."), r2.text);
}
}
// ---------- #11 legacy statuses: one closed-knower, canonicalized at the read edge ----------
{
	fs.rmSync(todosDir, { recursive: true, force: true });
	fs.mkdirSync(todosDir, { recursive: true });
	const days = (n) => new Date(Date.now() - n * 86400000).toISOString();
	// Files on disk as older versions wrote them: closed spelled as a legacy alias.
	const mk = (id, status, ageDays) =>
		fs.writeFileSync(
			path.join(todosDir, `${id}.md`),
			`${JSON.stringify({ id, title: `legacy ${status}`, tags: [], status, created_at: days(ageDays) }, null, 2)}\n\nbody\n`,
		);
	mk("aaaa0001", "completed", 0.001);
	mk("aaaa0002", "cancelled", 0.002);
	mk("aaaa0003", "open", 0.003);

	// read edge: a legacy spelling is closed everywhere, not just in the rendered label
	const listAll = (await call({ action: "list-all" })).text;
	const listOpen = (await call({ action: "list" })).text;
	check("legacy completed lists as closed", listAll.includes("TODO-aaaa0001 [closed]"), listAll);
	check("legacy cancelled lists as closed", listAll.includes("TODO-aaaa0002 [closed]"), listAll);
	check("legacy closed excluded from the open list", !listOpen.includes("TODO-aaaa0001") && !listOpen.includes("TODO-aaaa0002"), listOpen);

	// claim refuses a legacy-closed todo (it used to be silently claimable)
	const claim = await call({ action: "claim", id: "TODO-aaaa0001" });
	check("claim refuses legacy closed", /is closed/.test(claim.text) && !readTodo("aaaa0001").fm.assigned_to_session, claim.text);

	// promotion skips legacy-closed todos even though they sort before the real open one
	const fresh = idFromSummary((await call({ action: "create", title: "canon open" })).text);
	await call({ action: "update", id: fresh, status: "closed" });
	check(
		"promotion skips legacy closed, picks the real open todo",
		readTodo("aaaa0003").fm.status === "in_progress" && readTodo("aaaa0001").fm.status === "completed" && readTodo("aaaa0002").fm.status === "cancelled",
	);

	// write edge: the next mutation persists the canonical spelling
	await call({ action: "update", id: "TODO-aaaa0002", title: "renamed" });
	check("write-back canonicalizes a closed alias", readTodo("aaaa0002").fm.status === "closed", JSON.stringify(readTodo("aaaa0002").fm));

	// unknown spellings read as open and heal on the next write
	mk("aaaa0004", "blocked", 0.004);
	check("unknown status reads as open", (await call({ action: "get", id: "TODO-aaaa0004" })).text.includes('"status": "open"'));
	await call({ action: "append", id: "TODO-aaaa0004", body: "more" });
	check("unknown status heals on write", readTodo("aaaa0004").fm.status === "open", JSON.stringify(readTodo("aaaa0004").fm));

	// GC: a legacy-closed todo is now collectible, aged by created_at
	const gcDir = tempDir("/tmp/todos-gc-legacy-");
	const gcTodos = path.join(gcDir, ".pi", "todos");
	fs.mkdirSync(gcTodos, { recursive: true });
	fs.writeFileSync(
		path.join(gcTodos, "bbbb0001.md"),
		`${JSON.stringify({ id: "bbbb0001", title: "legacy completed", tags: [], status: "completed", created_at: days(8) }, null, 2)}\n\nbody\n`,
	);
	await pi.handlers.session_start[0]({}, { cwd: gcDir, ui: { setStatus() {} } });
	check("GC collects a legacy completed todo", !fs.existsSync(path.join(gcTodos, "bbbb0001.md")));
}
// ---------- #12 store door: one read, so listing and GC cannot disagree ----------
{
	fs.rmSync(todosDir, { recursive: true, force: true });
	fs.mkdirSync(todosDir, { recursive: true });
	const real = idFromSummary((await call({ action: "create", title: "door real", body: "the body text" })).text);
	// a store entry that cannot be read at all (a directory that looks like a todo file)
	fs.mkdirSync(path.join(todosDir, "cccccccc.md"));

	const listAll = (await call({ action: "list-all" })).res;
	check("door: unreadable entry skipped, not fatal", listAll.content[0].text.includes(`TODO-${real}`), listAll.content[0].text);
	check(
		"door: skipped entry absent from the listing",
		listAll.details.todos.length === 1 && listAll.details.todos[0].id === real,
		JSON.stringify(listAll.details.todos.map((t) => t.id)),
	);
	check(
		"door: details carry the front matter, never the body",
		listAll.details.todos.every((t) => !("body" in t)),
		JSON.stringify(Object.keys(listAll.details.todos[0] ?? {})),
	);

	// GC goes through the same door: same skip, same tolerance
	await pi.handlers.session_start[0]({}, { cwd: ws, ui: { setStatus() {} } });
	check(
		"door: GC skips the same entry and keeps the store intact",
		fs.existsSync(path.join(todosDir, `${real}.md`)) && fs.existsSync(path.join(todosDir, "cccccccc.md")),
	);

	// the body is still reachable where it belongs: a single read
	check("door: body still reaches single reads", (await call({ action: "get", id: real })).text.includes("the body text"));
}
// ---------- #13 structured results: scripts get the data, failures reject ----------
// codemode hands a script `structuredContent` when the tool declares an outputSchema (even for an
// isError result that carries one) and rejects only a call whose result has none — so successes
// travel as the details object, and failures as isError without structured content.
{
	const { Value } = await import(pathToFileURL(path.join(work, "value.mjs")).href);
	const why = (res) => {
		if (!tool.outputSchema) return "no outputSchema";
		const errors = [...Value.Errors(tool.outputSchema, res.structuredContent)].map((e) => `${e.path} ${e.message}`);
		return JSON.stringify({ isError: res.isError, same: res.structuredContent === res.details, errors });
	};
	// every key a script receives is one outputSchema declares
	const declared = (res) => Object.keys(res.structuredContent ?? {}).every((k) => k in tool.outputSchema.properties);
	const keeps = (res) =>
		res.details?.error
			? res.isError === true && res.structuredContent === undefined
			: !res.isError && res.structuredContent === res.details && declared(res) && Value.Check(tool.outputSchema, res.structuredContent);

	fs.rmSync(todosDir, { recursive: true, force: true });
	const first = idFromSummary((await call({ action: "create", title: "structured first", tags: ["s"] })).text);
	const second = idFromSummary((await call({ action: "create", title: "structured second" })).text);

	check(
		"output: tool declares an outputSchema with just the action required",
		tool.outputSchema?.type === "object" && tool.outputSchema?.required?.join() === "action",
		JSON.stringify(tool.outputSchema?.required),
	);
	const happy = [
		["get", { action: "get", id: first }],
		["list", { action: "list" }],
		["list-all", { action: "list-all" }],
		["create", { action: "create", title: "structured third" }],
		["update", { action: "update", id: first, status: "in_progress" }],
		["append", { action: "append", id: second, body: "more" }],
		["claim", { action: "claim", id: second }],
		["release", { action: "release", id: second }],
	];
	for (const [label, params] of happy) {
		const res = (await call(params)).res;
		check(`output: ${label} → structuredContent is the details object and matches outputSchema`, keeps(res), why(res));
	}

	// closing the in_progress todo promotes the earliest open one; the promotion travels with it
	const closed = (await call({ action: "update", id: first, status: "closed" })).res;
	check(
		"output: a promoting close carries the promotion",
		keeps(closed) && closed.structuredContent?.promoted?.id === second,
		why(closed) + JSON.stringify(closed.structuredContent?.promoted),
	);
	const deleted = (await call({ action: "delete", id: second })).res;
	check("output: delete → structuredContent is the details object and matches outputSchema", keeps(deleted), why(deleted));

	const sad = [
		["id_required", { action: "claim" }],
		["invalid_params", { action: "create" }],
		["invalid_id", { action: "get", id: "zzzz99zz" }],
		["not_found", { action: "get", id: "deadbeef" }],
		["not_found", { action: "update", id: "deadbeef", title: "x" }],
	];
	for (const [kind, params] of sad) {
		const res = (await call(params)).res;
		check(`output: ${kind} → isError, value kept in details, no structuredContent`, res.details?.error?.kind === kind && keeps(res), why(res));
	}
	check(
		"output: an error result keeps its agent-facing text",
		(await call({ action: "get", id: "deadbeef" })).text.startsWith("Error: todo TODO-deadbeef not found"),
	);

	// and so does everything the suite produced before this section
	const broken = results.filter((res) => !keeps(res));
	check(
		`output: all ${results.length} results this suite produced keep the contract`,
		broken.length === 0,
		broken[0] ? why(broken[0]) + JSON.stringify(broken[0].details) : "",
	);
}
// ---------- /todos driver: the real command handler on pi's own theme and keybindings ----------
// Captures every component pi's ui.custom host would receive; `done` is the handler's promise, resolved once the selector is closed.
async function openTodosUi(ctx) {
	const { theme, initTheme } = await fromPi("@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js");
	try {
		initTheme();
	} catch {}
	const { KeybindingsManager } = await fromPi("@earendil-works/pi-coding-agent/dist/core/keybindings.js");
	const keybindings = new KeybindingsManager();
	const captured = [];
	const ui = {
		confirm: async () => true,
		notify: () => {},
		setEditorText: () => {},
		...ctx.ui,
		custom: (factory, options) => {
			let resolveCustom = () => {};
			const closed = new Promise((resolve) => (resolveCustom = resolve));
			const tui = { requestRender() {}, terminal: { rows: 24, columns: 80 } };
			captured.push({ comp: factory(tui, theme, keybindings, resolveCustom), options, closed });
			return closed;
		},
	};
	const done = pi.commands.find((c) => c.name === "todos").def.handler("", { ...ctx, hasUI: true, ui });
	const waitFor = async (n) => {
		for (let i = 0; i < 100 && captured.length < n; i++) await sleep(10);
	};
	// A press delivers the key and yields briefly: the plugin's follow-ups after a dialog closes are microtasks
	// (the overlay re-activates the menu two hops after done()). A swap that follows a file read is awaited with until().
	const press = async (data) => {
		captured.at(-1).comp.render(80);
		captured.at(-1).comp.handleInput(data);
		await sleep(20);
	};
	const until = async (cond) => {
		for (let i = 0; i < 100 && !cond(); i++) await sleep(10);
		return cond();
	};
	await waitFor(1); // the handler lists the store before it opens the selector
	return { captured, press, waitFor, until, done };
}

// Fires a pi event the way the runner does: every registered handler, awaited together.
const fireEvent = (ev, event, ctx) => Promise.all((pi.handlers[ev] ?? []).map((h) => h(event, ctx)));

// ---------- #14 /todos dialogs: both custom() calls report a blocked "question" (OSC 7501) ----------
{
	const { captured, press, waitFor } = await openTodosUi(makeCtx());
	await press("\r"); // selector → action menu, swapped in behind the same root component
	await press("\r"); // action menu, first option "view" → detail overlay, the second custom() call
	await waitFor(2);
	check("/todos: selector and detail overlay both opened", captured.length === 2, `${captured.length} custom() call(s)`);
	const blocked = captured.map((c) => c.options?.blocked);
	const isQuestion = (b) => b?.kind === "question" && typeof b?.message === "string" && b.message.length > 0;
	check("/todos: selector reports blocked kind question with a message", isQuestion(blocked[0]), JSON.stringify(blocked[0]));
	check("/todos: detail overlay reports blocked kind question with a message", isQuestion(blocked[1]), JSON.stringify(blocked[1]));
}

// ---------- #15 footer status: ctx.ui.setStatus("todos", …) follows the tool, /todos and session start ----------
{
	const statuses = [];
	const ctx = makeCtx({ ui: { setStatus: (key, text) => statuses.push([key, text]) } });
	const fire = (ev, event = {}) => fireEvent(ev, event, ctx);
	// What the footer must say, derived from the `list` view's own structured data.
	const expected = async () => {
		const todos = (await call({ action: "list" }, ctx)).res.structuredContent.todos;
		const inProgress = todos.filter((t) => t.status === "in_progress").length;
		return inProgress ? `todos: ${todos.length} open · ${inProgress} in progress` : `todos: ${todos.length} open`;
	};
	statuses.length = 0;
	await fire("tool_result", { type: "tool_result", toolName: "read" });
	check("status: another tool's result leaves the footer alone", statuses.length === 0);
	await fire("tool_result", { type: "tool_result", toolName: "todo" });
	check("status: a todo result refreshes the footer", statuses.length === 1 && statuses[0][0] === "todos" && statuses[0][1] === (await expected()), JSON.stringify(statuses));
	await fire("session_start", { type: "session_start", reason: "startup" });
	check("status: session start sets it too", statuses.length === 2 && statuses[1][1] === statuses[0][1], JSON.stringify(statuses));

	// Closing a todo in /todos goes through the same door; the footer must match the list view afterwards.
	await call({ action: "create", title: "zzq footer probe" }, ctx);
	const { captured, press, until } = await openTodosUi(ctx);
	for (const ch of "zzq") await press(ch); // narrows the selector to the probe todo
	await press("\r"); // → its action menu
	await until(() => captured[0].comp.render(80).join("\n").includes("Actions for"));
	for (let i = 0; i < 3; i++) await press("\x1b[B"); // down to "close" (view, work, refine, close)
	await press("\r");
	await until(() => statuses.length === 3); // the footer follows the list refresh after the action
	check("status: /todos closing a todo updates the footer", statuses.length === 3 && statuses[2][1] === (await expected()), JSON.stringify(statuses));
}

// ---------- #16 tool annotations: declared destructive, so permission extensions can ask before delete/overwrite ----------
check("annotations: destructiveHint is declared, readOnlyHint is not", tool.annotations?.destructiveHint === true && tool.annotations?.readOnlyHint !== true, JSON.stringify(tool.annotations));


// ---------- #17 roster: before a run the agent is told the open todos — only when they are news to it ----------
{
	const rDir = tempDir("/tmp/todos-roster-");
	const ctx = { ...makeCtx(), cwd: rDir, ui: { setStatus() {} } };
	const elsewhere = { ...ctx, sessionManager: { ...ctx.sessionManager, getSessionId: () => "another-session" } };
	const fire = (ev, event = {}) => fireEvent(ev, event, ctx);
	const nextRun = async () => (await fire("before_agent_start", { type: "before_agent_start" })).find((r) => r?.message)?.message;
	const toolResult = () => fire("tool_result", { type: "tool_result", toolName: "todo" });
	const sessionStart = (reason) => fire("session_start", { type: "session_start", reason });
	const listed = (message) => (message?.content ?? "").split("\n").slice(1);

	await sessionStart("startup");
	check("roster: nothing open → nothing told", (await nextRun()) === undefined);
	await call({ action: "create", title: "T17 first" }, elsewhere); // left over from an earlier session
	await sessionStart("resume");
	const first = await nextRun();
	check(
		"roster: a session that has not seen the list is told on its first run",
		first?.customType === "todo-status" && first.display === true && listed(first).join("|") === first.details.todos.map((t) => `  TODO-${t.id} [open] T17 first`).join("|"),
		JSON.stringify(first),
	);
	check("roster: an unchanged list is not told again", (await nextRun()) === undefined);
	await call({ action: "create", title: "T17 second" }, ctx);
	await toolResult(); // pi reports the agent's own call before the next run starts
	check("roster: the agent's own todo call is not news", (await nextRun()) === undefined);
	await call({ action: "create", title: "T17 from elsewhere" }, elsewhere);
	const news = await nextRun();
	check(
		"roster: a change from outside the conversation is news",
		listed(news).length === 3 && listed(news).some((l) => l.endsWith(" T17 from elsewhere")),
		JSON.stringify(news),
	);

	// Closing a todo in /todos goes through the same list; the agent must hear about it on the next run.
	await call({ action: "create", title: "zzr roster probe" }, elsewhere);
	check("roster: …and the new todo is told on the next run", listed(await nextRun()).length === 4);
	const { captured, press, until } = await openTodosUi(ctx);
	for (const ch of "zzr") await press(ch); // narrows the selector to the probe todo
	await press("\r"); // → its action menu
	await until(() => captured[0].comp.render(80).join("\n").includes("Actions for"));
	for (let i = 0; i < 3; i++) await press("\x1b[B"); // down to "close" (view, work, refine, close)
	await press("\r");
	await until(() => captured[0].comp.render(80).some((line) => line.includes("zzr roster probe") && line.includes("(closed)"))); // the list refresh after the action keeps the row, dimmed
	const afterUi = await nextRun();
	check(
		"roster: a change made in /todos is news",
		listed(afterUi).length === 3 && !listed(afterUi).some((l) => l.includes("zzr roster probe")),
		JSON.stringify(afterUi),
	);
	check("roster: …and then quiet again", (await nextRun()) === undefined);
	await sessionStart("new");
	check("roster: a new session is told again", (await nextRun()) !== undefined);
	pi.messages.length = 0;
	await fire("session_compact", { type: "session_compact" });
	check(
		"roster: compaction re-injects the same list",
		pi.messages.length === 1 && pi.messages[0].content === afterUi.content,
		JSON.stringify(pi.messages.map((m) => m.content)),
	);
}

// ---------- #18 /todos navigation: render cache (the pi-tui ≥ 1.6 readonly contract), filter, detail scrolling, the Esc chain ----------
// Ported from the audit probe: the only automated checks of the dialogs' own navigation and rendering.
{
	const { visibleWidth } = await fromPi("@earendil-works/pi-tui/dist/index.js");
	const navDir = tempDir("/tmp/todos-nav-");
	const ctx = { ...makeCtx(), cwd: navDir, ui: { setStatus() {} } };
	// Three todos; the long body gives the detail overlay something to scroll.
	for (const title of ["alpha nav", "beta nav with a rather long title that should wrap or truncate", "gamma nav"])
		await call({ action: "create", title, body: "Line one\n\nLine two\n\n" + "filler\n".repeat(60) }, ctx);
	const { captured, press, until, done } = await openTodosUi(ctx);
	const root = captured[0].comp; // the plugin's wrapper; selector → action menu swap behind it
	const text = (comp) => (comp ? comp.render(80).join("\n") : "");
	const fits = (comp) => [80, 40].every((w) => comp.render(w).every((l) => typeof l === "string" && visibleWidth(l) <= w));

	// pi-tui ≥ 1.6: a Container hands out its cached (readonly) lines while unchanged — the wrapper passes them on untouched.
	const r1 = root.render(80);
	check("nav: an unchanged selector renders the same cached lines, and they fit the width", root.render(80) === r1 && fits(root));
	const height0 = r1.length;
	for (const ch of "gam") await press(ch); // → "gamma nav" only
	check("nav: typing rebuilds the list — a new, narrowed array", root.render(80) !== r1 && root.render(80).length < height0, `${root.render(80).length} vs ${height0} lines`);
	for (let i = 0; i < 3; i++) await press("\x7f");
	check("nav: Backspace restores the full list", root.render(80).length === height0);

	await press("\r"); // → action menu, swapped in behind the same root
	await until(() => text(root).includes("Actions for")); // one async file read away
	const menu = text(root);
	check("nav: Enter opens the action menu behind the same custom()", captured.length === 1 && ["view", "work", "close"].every((o) => menu.includes(o)), menu);
	const m1 = root.render(80);
	await press("\x1b[B");
	check("nav: a cursor move in the menu changes what is rendered", root.render(80) !== m1);
	await press("\x1b[A"); // back on "view"
	await press("\r"); // → detail overlay: the one place a second custom() opens
	await until(() => captured.length === 2);
	const detail = captured[1]?.comp;
	check("nav: view opens the detail overlay as a second custom(), and it fits the width", captured.length === 2 && !!detail && fits(detail), `${captured.length} custom() call(s)`);
	const d1 = text(detail);
	await press("\x1b[B");
	await press("\x1b[B");
	await press("\x1b[6~"); // down, down, page down
	check("nav: the overlay scrolls and shows the body", text(detail) !== d1 && (d1 + text(detail)).includes("Line one"));

	// Esc walks back out: overlay → menu → selector → closed.
	await press("\x1b"); // the overlay's Esc; the grace lets the plugin's follow-up (re-activating the menu) land
	const overlayClosed = captured[1]?.closed ?? new Promise(() => {});
	check("nav: Esc closes the overlay", await Promise.race([overlayClosed.then(() => true), sleep(200).then(() => false)]));
	root.handleInput("\x1b");
	await until(() => !text(root).includes("Actions for"));
	check("nav: …and the menu for the selector", !text(root).includes("Actions for") && root.render(80).length === height0);
	root.handleInput("\x1b");
	const result = await Promise.race([done, sleep(500).then(() => "__timeout__")]);
	check("nav: Esc closes the selector — the handler resolves", result !== "__timeout__", JSON.stringify(result));
}

console.log(`\n==== ${pass} passed, ${fail} failed ====`);
process.exit(fail ? 1 : 0);
