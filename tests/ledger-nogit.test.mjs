import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../scripts/ledger.mjs", import.meta.url));

function run(...args) {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  assert.equal(result.error, undefined, `helper crashed: ${result.error}`);
  return { code: result.status, out: result.stdout, err: result.stderr };
}

function scratch(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "mabb-nogit-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const read = (file) => readFileSync(file, "utf8");
const write = (file, text) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const backup = (target, round, ...files) => run("backup", "--target", target, "--round", String(round), "--", ...files);
const fail = (target, round) => run("fail", "--target", target, "--round", String(round));
const state = (dir, ...parts) => path.join(dir, ".agents", "mabb", ...parts);

test("backup and fail: originals are restored, new files removed, before/after kept, empty folders pruned", (t) => {
  const dir = scratch(t);
  write(path.join(dir, "edit.txt"), "before\n");
  const backed = backup(dir, 1, "edit.txt", "deep/new/again.txt");
  assert.equal(backed.code, 0, backed.err);
  assert.match(backed.out, /backup: round 1 — edit\.txt, deep\/new\/again\.txt \(new\)/);
  write(path.join(dir, "edit.txt"), "after\n");
  write(path.join(dir, "deep", "new", "again.txt"), "created\n");
  const failed = fail(dir, 1);
  assert.equal(failed.code, 0, failed.err);
  assert.match(failed.out, /fail: round 1 reverted — before\/after copies kept in \.agents\/mabb\/failed\/1\//);
  assert.equal(read(path.join(dir, "edit.txt")), "before\n");
  assert.equal(existsSync(path.join(dir, "deep")), false);
  const kept = state(dir, "failed", "1");
  assert.equal(read(path.join(kept, "before", "edit.txt")), "before\n");
  assert.equal(read(path.join(kept, "after", "edit.txt")), "after\n");
  assert.equal(read(path.join(kept, "after", "deep", "new", "again.txt")), "created\n");
  assert.equal(existsSync(path.join(kept, "before", "deep")), false);
  assert.equal(existsSync(state(dir, "backup")), false);
});

test("backup and fail: a deleted original comes back", (t) => {
  const dir = scratch(t);
  write(path.join(dir, "gone.txt"), "still here\n");
  assert.equal(backup(dir, 3, "gone.txt").code, 0);
  rmSync(path.join(dir, "gone.txt"));
  assert.equal(fail(dir, 3).code, 0);
  assert.equal(read(path.join(dir, "gone.txt")), "still here\n");
  assert.equal(existsSync(state(dir, "failed", "3", "after")), false);
});

test("backup and fail work on a single-file target", (t) => {
  const dir = scratch(t);
  const file = path.join(dir, "AGENTS.md");
  write(file, "# entry\n");
  assert.equal(backup(file, 1, "AGENTS.md").code, 0);
  write(file, "# entry\n\nchanged\n");
  assert.equal(fail(file, 1).code, 0);
  assert.equal(read(file), "# entry\n");
});

test("fail still restores a single-file target that the round deleted or renamed", (t) => {
  const dir = scratch(t);
  const file = path.join(dir, "AGENTS.md");
  const gone = `fail: target not found: ${file} — its folder ${dir} is used instead`;
  write(file, "# entry\n");
  assert.equal(backup(file, 1, "AGENTS.md").code, 0);
  rmSync(file);
  const deleted = fail(file, 1);
  assert.equal(deleted.code, 0, deleted.err);
  assert.deepEqual(deleted.out.split("\n").slice(0, 2), [gone, "fail: round 1 reverted — before/after copies kept in .agents/mabb/failed/1/"]);
  assert.equal(read(file), "# entry\n");
  assert.equal(backup(file, 2, "AGENTS.md").code, 0);
  renameSync(file, path.join(dir, "CLAUDE.md"));
  const renamed = fail(file, 2);
  assert.equal(renamed.code, 0, renamed.err);
  assert.match(renamed.out, new RegExp(`^${gone.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\nfail: round 2 reverted`));
  assert.equal(read(file), "# entry\n");
  const missing = path.join(dir, "gone.md");
  assert.match(backup(missing, 3, "gone.md").err, /ledger: target not found: /);
  assert.match(run("fail", "--target", missing, "--round", "3").err, /ledger: no backup to fail — run backup before the round's first edit/);
  assert.match(run("fail", "--target", path.join(dir, "nowhere", "gone.md"), "--round", "3").err, /ledger: target not found: /);
});

test("backup: the files of a round are declared once", (t) => {
  const dir = scratch(t);
  write(path.join(dir, "a.txt"), "a\n");
  write(path.join(dir, "b.txt"), "b\n");
  write(path.join(dir, "c.txt"), "c\n");
  const manifest = state(dir, "backup", "manifest.json");
  assert.equal(backup(dir, 1, "a.txt").code, 0);
  write(path.join(dir, "a.txt"), "edited in round 1\n");
  const again = backup(dir, 1, "a.txt");
  assert.equal(again.code, 0, again.err);
  assert.deepEqual(JSON.parse(read(manifest)), { round: 1, files: [{ path: "a.txt", existed: true }] });
  assert.equal(read(state(dir, "backup", "files", "a.txt")), "a\n");
  const late = backup(dir, 1, "a.txt", "b.txt", "c.txt");
  assert.equal(late.code, 2);
  assert.match(late.err, /ledger: backup: round 1 already declared its files — b\.txt, c\.txt came later\. Run `fail --round 1` to undo this attempt, then start the round over listing every file up front/);
  assert.equal(backup(dir, 2, "b.txt").code, 0);
  assert.deepEqual(JSON.parse(read(manifest)), { round: 2, files: [{ path: "b.txt", existed: true }] });
});

test("backup: a new round's backup replaces the previous round's down to its last copy", (t) => {
  const dir = scratch(t);
  write(path.join(dir, "a.txt"), "a\n");
  write(path.join(dir, "deep", "nested.txt"), "nested\n");
  write(path.join(dir, "b.txt"), "b\n");
  assert.equal(backup(dir, 1, "a.txt", "deep/nested.txt").code, 0);
  assert.deepEqual(readdirSync(state(dir, "backup", "files")).sort(), ["a.txt", "deep"]);
  const next = backup(dir, 2, "b.txt");
  assert.equal(next.code, 0, next.err);
  assert.deepEqual(readdirSync(state(dir, "backup", "files")).sort(), ["b.txt"]);
});

test("backup: a backup left by an aborted run is never merged, and fail undoes that run", (t) => {
  const dir = scratch(t);
  write(path.join(dir, "a.txt"), "original\n");
  assert.equal(backup(dir, 1, "a.txt").code, 0);
  write(path.join(dir, "a.txt"), "half-done edit from the aborted run\n");
  write(path.join(dir, "late.txt"), "new\n");
  const fresh = backup(dir, 1, "a.txt", "late.txt");
  assert.equal(fresh.code, 2);
  assert.match(fresh.err, /round 1 already declared its files — late\.txt came later/);
  assert.equal(fail(dir, 1).code, 0);
  assert.equal(read(path.join(dir, "a.txt")), "original\n");
  assert.equal(read(state(dir, "failed", "1", "after", "a.txt")), "half-done edit from the aborted run\n");
  assert.equal(backup(dir, 1, "a.txt", "late.txt").code, 0);
});

test("backup: symlinks, folders and mabb's own state are refused; dotted names and other .agents files are not", (t) => {
  const dir = scratch(t);
  write(path.join(dir, "real.txt"), "real\n");
  write(path.join(dir, "notes", "..hidden"), "dot\n");
  write(path.join(dir, ".agents", "mabb", "ledger.md"), "state\n");
  write(path.join(dir, ".agents", "other.md"), "someone's shared skill\n");
  symlinkSync(path.join(dir, "real.txt"), path.join(dir, "link.txt"));
  const link = backup(dir, 1, "link.txt");
  assert.equal(link.code, 2);
  assert.match(link.err, /ledger: backup: link\.txt is a symlink — no-git mode does not back symlinks up; polish the real file instead/);
  const own = backup(dir, 2, ".agents/mabb/ledger.md");
  assert.equal(own.code, 2);
  assert.match(own.err, /is mabb's own state, not a round's file/);
  assert.equal(backup(dir, 3, ".AGENTS/MABB/ledger.md").code, 2);
  mkdirSync(path.join(dir, "sub"));
  const folder = backup(dir, 4, "sub");
  assert.equal(folder.code, 2);
  assert.match(folder.err, /ledger: backup: sub is not a regular file/);
  const outside = path.join(dir, "..", `${path.basename(dir)}-outside.txt`);
  write(outside, "x\n");
  t.after(() => rmSync(outside, { force: true }));
  const escape = backup(dir, 5, "../x.txt");
  assert.equal(escape.code, 2);
  assert.match(escape.err, /ledger: backup: \.\.\/x\.txt is not inside the target directory/);
  assert.equal(backup(dir, 6, outside).code, 2);
  assert.equal(backup(dir, 7, dir).code, 2);
  const allowed = backup(dir, 8, "notes/..hidden", ".agents/other.md");
  assert.equal(allowed.code, 0, allowed.err);
});

test("backup and fail: a file behind a symlink is refused, so nothing is copied from or restored outside the target", (t) => {
  const root = scratch(t);
  const dir = path.join(root, "dir");
  mkdirSync(dir);
  const outside = path.join(root, "outside");
  write(path.join(outside, "secret.txt"), "OUTSIDE-BEFORE\n");
  symlinkSync(outside, path.join(dir, "link"));
  symlinkSync(".agents/mabb", path.join(dir, "alias"));
  const behind = backup(dir, 1, "link/secret.txt");
  assert.equal(behind.code, 2);
  assert.match(behind.err, /ledger: backup: link\/secret\.txt is behind the symlink link — no-git mode does not back up through one; polish the real file instead/);
  const alias = backup(dir, 1, "alias/ledger.md");
  assert.equal(alias.code, 2);
  assert.match(alias.err, /ledger: backup: alias\/ledger\.md is behind the symlink alias — no-git mode does not back up through one; polish the real file instead/);
  assert.equal(existsSync(state(dir, "backup")), false);
  write(state(dir, "backup", "manifest.json"), JSON.stringify({ round: 1, files: [{ path: "link/secret.txt", existed: true }] }));
  write(state(dir, "backup", "files", "link", "secret.txt"), "OUTSIDE-BEFORE\n");
  write(path.join(outside, "secret.txt"), "EDITED\n");
  const escaped = fail(dir, 1);
  assert.equal(escaped.code, 2);
  assert.match(escaped.err, /ledger: fail: link\/secret\.txt is behind the symlink link — restore it by hand from .*\.agents\/mabb\/backup\/files\/link\/secret\.txt/);
  assert.equal(read(path.join(outside, "secret.txt")), "EDITED\n");
  assert.equal(existsSync(state(dir, "failed")), false);
  assert.equal(existsSync(state(dir, "backup")), true);
});

test("a backup manifest naming a path outside the target, or mabb's own state, is refused by both commands", (t) => {
  const root = scratch(t);
  const dir = path.join(root, "dir");
  mkdirSync(dir);
  write(path.join(dir, "a.txt"), "a\n");
  for (const [listed, copy] of [
    ["../evil/pwn.txt", ["evil", "pwn.txt"]],
    [".agents/mabb/backup/files/pwn.txt", ["files", "pwn.txt"]],
  ]) {
    write(state(dir, "backup", ...copy), "PWNED\n");
    write(state(dir, "backup", "manifest.json"), JSON.stringify({ round: 1, files: [{ path: listed, existed: true }] }));
    const refused = `ledger: backup manifest names a path no round may touch: ${listed} (`;
    const failed = fail(dir, 1);
    assert.equal(failed.code, 2, listed);
    assert.ok(failed.err.startsWith(refused), failed.err);
    assert.match(failed.err, / — remove \.agents\/mabb\/backup and back the round's files up again before editing/);
    const backed = backup(dir, 1, "a.txt");
    assert.equal(backed.code, 2, listed);
    assert.ok(backed.err.startsWith(refused), backed.err);
  }
  assert.equal(existsSync(path.join(root, "evil")), false);
});

test("backup and fail refuse mabb's state when a symlink stands in its way", (t) => {
  const dir = scratch(t);
  const elsewhere = `${dir}-elsewhere`;
  mkdirSync(elsewhere);
  t.after(() => rmSync(elsewhere, { recursive: true, force: true }));
  const rule = "is a symlink — mabb keeps its state in a real directory inside the target, never through a link";
  write(path.join(dir, "a.txt"), "a\n");
  mkdirSync(path.join(dir, ".agents"));
  symlinkSync(elsewhere, path.join(dir, ".agents", "mabb"));
  const linked = backup(dir, 1, "a.txt");
  assert.equal(linked.code, 2);
  assert.match(linked.err, new RegExp(`ledger: backup: \\.agents/mabb ${rule}`));
  assert.deepEqual(readdirSync(elsewhere), []);
  rmSync(path.join(dir, ".agents", "mabb"));
  assert.equal(backup(dir, 1, "a.txt").code, 0);
  write(path.join(dir, "a.txt"), "edited\n");
  rmSync(state(dir, "backup", "files", "a.txt"));
  symlinkSync(path.join(dir, "a.txt"), state(dir, "backup", "files", "a.txt"));
  const source = fail(dir, 1);
  assert.equal(source.code, 2);
  assert.match(source.err, new RegExp(`ledger: fail: \\.agents/mabb/backup/files/a\\.txt ${rule}`));
  assert.equal(read(path.join(dir, "a.txt")), "edited\n");
  assert.equal(existsSync(state(dir, "failed")), false);
  rmSync(state(dir, "backup", "files", "a.txt"));
  assert.equal(read(path.join(dir, "a.txt")), "edited\n");
  write(state(dir, "backup", "files", "a.txt"), "a\n");
  mkdirSync(state(dir, "failed"));
  symlinkSync("nowhere", state(dir, "failed", "1"));
  const destination = fail(dir, 1);
  assert.equal(destination.code, 2);
  assert.match(destination.err, new RegExp(`ledger: fail: \\.agents/mabb/failed/1 ${rule}`));
  assert.equal(read(path.join(dir, "a.txt")), "edited\n");
  assert.equal(existsSync(state(dir, "backup")), true);
  assert.deepEqual(readdirSync(elsewhere), []);
});

test("backup and fail: every mismatch fails loud", (t) => {
  const dir = scratch(t);
  write(path.join(dir, "a.txt"), "a\n");
  assert.equal(run("backup", "--target", dir, "--round", "1").code, 2);
  assert.equal(backup(dir, 0, "a.txt").code, 2);
  assert.equal(run("fail", "--target", dir, "--round", "1").code, 2);
  const noBackup = run("fail", "--target", dir, "--round", "1");
  assert.equal(noBackup.code, 2);
  assert.match(noBackup.err, /ledger: no backup to fail — run backup before the round's first edit/);
  assert.equal(backup(dir, 1, "a.txt").code, 0);
  const wrongRound = fail(dir, 2);
  assert.equal(wrongRound.code, 2);
  assert.match(wrongRound.err, /ledger: the backup is for round 1, not 2/);
  assert.equal(fail(dir, 1).code, 0);
  const twice = fail(dir, 1);
  assert.equal(twice.code, 2);
  assert.match(twice.err, /no backup to fail/);
});

test("fail checks everything before it touches anything", (t) => {
  const dir = scratch(t);
  write(path.join(dir, "a.txt"), "before\n");
  assert.equal(backup(dir, 1, "a.txt", "new.txt").code, 0);
  write(path.join(dir, "a.txt"), "after\n");
  mkdirSync(path.join(dir, "new.txt"));
  const folder = fail(dir, 1);
  assert.equal(folder.code, 2);
  assert.match(folder.err, /ledger: fail: new\.txt became a directory during round 1 — it did not exist before this round: delete it by hand/);
  assert.equal(read(path.join(dir, "a.txt")), "after\n");
  assert.equal(existsSync(state(dir, "failed", "1")), false);
  assert.equal(existsSync(state(dir, "backup")), true);
  rmSync(path.join(dir, "new.txt"), { recursive: true });
  rmSync(path.join(dir, "a.txt"));
  symlinkSync(state(dir, "backup", "files", "a.txt"), path.join(dir, "a.txt"));
  const link = fail(dir, 1);
  assert.equal(link.code, 2);
  assert.match(link.err, /ledger: fail: a\.txt became a symlink during round 1 — restore it by hand from/);
  assert.ok(lstatSync(path.join(dir, "a.txt")).isSymbolicLink());
  rmSync(path.join(dir, "a.txt"));
  write(path.join(dir, "a.txt"), "after\n");
  assert.equal(fail(dir, 1).code, 0);
});

test("fail: a round that is reopened and fails again is reverted too, each attempt keeping its own copies", (t) => {
  const dir = scratch(t);
  write(path.join(dir, "a.txt"), "one\n");
  write(path.join(dir, "b.txt"), "two\n");
  assert.equal(backup(dir, 1, "a.txt").code, 0);
  write(path.join(dir, "a.txt"), "first try\n");
  assert.equal(backup(dir, 1, "a.txt", "b.txt").code, 2);
  assert.equal(fail(dir, 1).code, 0);
  assert.equal(backup(dir, 1, "a.txt", "b.txt").code, 0);
  write(path.join(dir, "a.txt"), "second try\n");
  write(path.join(dir, "b.txt"), "second try too\n");
  const again = fail(dir, 1);
  assert.equal(again.code, 0, again.err);
  assert.match(again.out, /fail: round 1 reverted — before\/after copies kept in \.agents\/mabb\/failed\/1-2\//);
  assert.equal(read(path.join(dir, "a.txt")), "one\n");
  assert.equal(read(path.join(dir, "b.txt")), "two\n");
  const first = state(dir, "failed", "1");
  assert.equal(read(path.join(first, "before", "a.txt")), "one\n");
  assert.equal(read(path.join(first, "after", "a.txt")), "first try\n");
  assert.equal(existsSync(path.join(first, "after", "b.txt")), false);
  const second = state(dir, "failed", "1-2");
  assert.equal(read(path.join(second, "before", "a.txt")), "one\n");
  assert.equal(read(path.join(second, "before", "b.txt")), "two\n");
  assert.equal(read(path.join(second, "after", "a.txt")), "second try\n");
  assert.equal(read(path.join(second, "after", "b.txt")), "second try too\n");
  assert.equal(read(path.join(first, "after", "a.txt")), "first try\n");
  assert.equal(existsSync(state(dir, "backup")), false);
  assert.equal(backup(dir, 1, "b.txt").code, 0);
  write(path.join(dir, "b.txt"), "third try\n");
  assert.match(fail(dir, 1).out, /before\/after copies kept in \.agents\/mabb\/failed\/1-3\//);
  assert.equal(read(path.join(dir, "b.txt")), "two\n");
});

test("fail: a restore that stopped on an error is reported and can simply be rerun", { skip: process.platform === "win32" ? "needs POSIX directory permissions" : process.getuid?.() === 0 ? "root writes into a read-only directory anyway" : false }, (t) => {
  const dir = scratch(t);
  write(path.join(dir, "a", "a.txt"), "A\n");
  write(path.join(dir, "sub", "b.txt"), "B\n");
  assert.equal(backup(dir, 1, "a/a.txt", "sub/b.txt").code, 0);
  write(path.join(dir, "a", "a.txt"), "red\n");
  rmSync(path.join(dir, "sub", "b.txt"));
  const locked = path.join(dir, "sub");
  chmodSync(locked, 0o555);
  let stopped;
  try {
    stopped = fail(dir, 1);
  } finally {
    chmodSync(locked, 0o755);
  }
  assert.equal(stopped.code, 4);
  assert.match(stopped.err, /^ledger: internal error — EACCES: permission denied, copyfile /);
  assert.equal(read(path.join(dir, "a", "a.txt")), "A\n");
  const rerun = fail(dir, 1);
  assert.equal(rerun.code, 0, rerun.err);
  assert.match(rerun.out, /fail: round 1 reverted — before\/after copies kept in \.agents\/mabb\/failed\/1-2\//);
  assert.equal(read(path.join(dir, "sub", "b.txt")), "B\n");
  assert.equal(existsSync(state(dir, "failed", "1-2", "after", "a", "a.txt")), false);
  assert.equal(read(state(dir, "failed", "1-2", "before", "a", "a.txt")), "A\n");
  assert.equal(existsSync(state(dir, "backup")), false);
});

test("a malformed backup manifest is misuse, never a crash", (t) => {
  const dir = scratch(t);
  write(state(dir, "backup", "manifest.json"), JSON.stringify({ round: 1 }));
  const result = backup(dir, 1, "a.txt");
  assert.equal(result.code, 2);
  assert.match(result.err, /ledger: backup manifest is malformed \(.*manifest\.json\) — remove \.agents\/mabb\/backup and back the round's files up again before editing/);
  write(state(dir, "backup", "manifest.json"), "{not json");
  const unreadable = backup(dir, 1, "a.txt");
  assert.equal(unreadable.code, 2);
  assert.match(unreadable.err, /ledger: backup manifest is unreadable/);
});
