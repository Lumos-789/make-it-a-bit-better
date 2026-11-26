import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../scripts/ledger.mjs", import.meta.url));
const MARKER = "<!-- mabb-ledger v2 -->";
const HEAD = "| # | date | dimension | angle | commit | files | evidence |";
const SEP = "|---|------|-----------|-------|--------|-------|----------|";
const LENSES = "- #1: first-time user, picky daily user, auditor";
const PRIVACY = ".agents/mabb/ledger.md is neither ignored nor tracked, so a commit could sweep it in — append `.agents/mabb/` to .gitignore (to .git/info/exclude instead when .gitignore carries someone else's change; see \"Ledger privacy\" in SKILL.md)";

function run(...args) {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  assert.equal(result.error, undefined, `helper crashed: ${result.error}`);
  return { code: result.status, out: result.stdout, err: result.stderr };
}

function git(dir, ...args) {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", "-C", dir, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function scratch(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "mabb-ledger-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function repo(t, { ignoreLedger = true } = {}) {
  const dir = scratch(t);
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "mabb test");
  writeFileSync(path.join(dir, ".gitignore"), ignoreLedger ? "node_modules/\n.agents/mabb/\n" : "node_modules/\n");
  writeFileSync(path.join(dir, "a.txt"), "one\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

function commit(dir, subject, body = "", file = "a.txt") {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  appendFileSync(path.join(dir, file), `${subject}\n`);
  git(dir, "add", "--", file);
  git(dir, "commit", "-q", "-m", subject, ...(body ? ["-m", body] : []));
  return git(dir, "rev-parse", "HEAD");
}

function ledgerPath(dir) {
  return path.join(dir, ".agents", "mabb", "ledger.md");
}

function writeLedger(dir, text) {
  mkdirSync(path.dirname(ledgerPath(dir)), { recursive: true });
  writeFileSync(ledgerPath(dir), text);
}

function row(n, commitHash, over = {}) {
  const cell = { dimension: "microcopy", angle: `angle ${n}`, files: "a.txt", evidence: "node --test 1/1", ...over };
  return `| ${n} | 2026-11-27 | ${cell.dimension} | ${cell.angle} | ${commitHash} | ${cell.files} | ${cell.evidence} |`;
}

const short = (hash) => hash.slice(0, 7);

function ledgerText(rows, lenses = LENSES) {
  return [MARKER, "# mabb ledger — demo", "", HEAD, SEP, ...rows, "", "## Dimensions touched", "- microcopy", "", "## Next round", "- steer toward speed", "", "## Lenses used", lenses, ""].join("\n");
}

const check = (target, ...flags) => run("check", "--target", target, ...flags);

test("check: no ledger and no round commits means round 1", (t) => {
  const result = check(repo(t));
  assert.equal(result.code, 0);
  assert.match(result.out, /ledger: none yet — this is round 1/);
});

test("check: a row that matches its commit passes and names the next round", (t) => {
  const dir = repo(t);
  const hash = commit(dir, "mabb #1: first angle", "who feels it: daily users\nevidence: node --test 1/1");
  writeLedger(dir, ledgerText([row(1, short(hash))]));
  const result = check(dir);
  assert.equal(result.code, 0, result.out);
  assert.match(result.out, /ledger: PASS — next round 2 \(1 full row\), \d+\/12000 bytes/);
});

test("check: a commit the repository no longer holds is reported, and so is a round that merely moved", (t) => {
  const dir = repo(t);
  writeLedger(dir, ledgerText([row(1, "deadbee")]));
  const gone = check(dir);
  assert.equal(gone.code, 1);
  assert.match(gone.out, /row #1: commit deadbee is no longer reachable — history was rewritten\. Take its files from `git show deadbee` if that still prints, else from the old row; set the cell to `lost`\. A `lost` row is a record, not proof: when its change is missing from the tree too, write `change gone` in evidence and return its angle to the Backlog/);
  writeLedger(dir, ledgerText([row(1, "lost")]));
  const marked = check(dir);
  assert.equal(marked.code, 0, marked.out);
  const hash = commit(dir, "mabb #1: first angle");
  writeLedger(dir, ledgerText([row(1, "deadbee")]));
  const moved = check(dir);
  assert.equal(moved.code, 1);
  assert.match(moved.out, new RegExp(`row #1: commit deadbee is gone \\(history rewritten\\) but round #1 now lives at ${short(hash)} "mabb #1: first angle" — update the cell to that hash`));
  writeLedger(dir, ledgerText([row(1, "lost")]));
  const wrongLost = check(dir);
  assert.equal(wrongLost.code, 1);
  assert.match(wrongLost.out, new RegExp(`row #1 says \`lost\` but round #1 is in this repository: ${short(hash)} "mabb #1: first angle" — put its hash back`));
});

test("check: a commit that still exists but sits on no branch counts as gone", (t) => {
  const dir = repo(t);
  const orphan = commit(dir, "mabb #1: squashed away later");
  git(dir, "reset", "-q", "--hard", "HEAD~1");
  writeLedger(dir, ledgerText([row(1, short(orphan))]));
  const result = check(dir);
  assert.equal(result.code, 1);
  assert.match(result.out, /row #1: commit \w+ is no longer reachable — history was rewritten \(the object lingers locally until garbage collection\)\. Take its files from `git show \w+` if that still prints/);
  writeLedger(dir, ["# mabb ledger — demo", "", "| # | date | dimension | angle | who feels it | change | commit | evidence |", "|---|---|---|---|---|---|---|---|", `| 1 | 2026-11-03 | microcopy | a | b | c | ${short(orphan)} | d |`, ""].join("\n"));
  const legacy = check(dir);
  assert.equal(legacy.code, 3);
  assert.ok(legacy.out.includes(`  - row #1 commit ${short(orphan)}: gone from every branch (the object lingers locally until garbage collection) — write \`lost\``), legacy.out);
});

test("check: a hash that does not cite its round, or files outside its commit, are reported", (t) => {
  const dir = repo(t);
  const stranger = commit(dir, "unrelated change");
  writeLedger(dir, ledgerText([row(1, short(stranger))]));
  const cited = check(dir);
  assert.equal(cited.code, 1);
  assert.match(cited.out, new RegExp(`row #1: commit ${short(stranger)} is "unrelated change" — it does not cite mabb #1 \\(wrong hash\\? a row imported from a legacy ledger whose commit kept another message is written \`v1 <hash>\`\\)`));
  writeLedger(dir, ledgerText([row(1, `v1 ${short(stranger)}`)]));
  const imported = check(dir);
  assert.equal(imported.code, 0, imported.out);
  const hash = commit(dir, "mabb #1: first angle");
  writeLedger(dir, ledgerText([row(1, short(hash), { files: "a.txt, b.txt" })]));
  const stray = check(dir);
  assert.equal(stray.code, 1);
  assert.match(stray.out, /row #1: not in commit \w+: b\.txt/);
});

test("check: the round number is matched whole, and non-ASCII paths are compared as written", (t) => {
  const dir = repo(t);
  const hashes = Array.from({ length: 12 }, (_, index) => commit(dir, `mabb #${index + 1}: angle ${index + 1}`));
  const rows = hashes.map((hash, index) => row(index + 1, short(hash)));
  writeLedger(dir, ledgerText(rows, "- #12: first-time user, picky daily user, auditor"));
  assert.equal(check(dir).code, 0, check(dir).out);
  writeLedger(dir, ledgerText([row(1, short(hashes[11])), ...rows.slice(1)], "- #12: first-time user, picky daily user, auditor"));
  const prefix = check(dir);
  assert.equal(prefix.code, 1);
  assert.match(prefix.out, new RegExp(`row #1: commit ${short(hashes[11])} is "mabb #12: angle 12" — it does not cite mabb #1`));
  const other = repo(t);
  const doc = commit(other, "mabb #1: add doc", "", "docs/说明.md");
  writeLedger(other, ledgerText([row(1, short(doc), { files: "docs/说明.md" })]));
  const unicode = check(other);
  assert.equal(unicode.code, 0, unicode.out);
});

test("check: a round commit without a row is reported in every direction", (t) => {
  const dir = repo(t);
  const first = commit(dir, "mabb #1: first angle");
  const noLedger = check(dir);
  assert.equal(noLedger.code, 1);
  assert.match(noLedger.out, /this repository already holds mabb round commits \(#1\) but has no ledger/);
  commit(dir, "mabb #2: second angle");
  writeLedger(dir, ledgerText([row(1, short(first))]));
  const unrecorded = check(dir);
  assert.equal(unrecorded.code, 1);
  assert.match(unrecorded.out, /round commit for #2 exists but the ledger has no row: \w+ "mabb #2: second angle" — an earlier run stopped before recording; rebuild the row from the commit \(angle from its subject, files from its diff, who feels it \+ evidence from its body\)/);
  commit(dir, "mabb #3: bad idea");
  const revert = commit(dir, "mabb #3: revert");
  const reverted = check(dir);
  assert.equal(reverted.code, 1);
  assert.ok(reverted.out.includes("round commits for #3 exist but the ledger has no row: "));
  assert.ok(reverted.out.includes(`it was reverted (${short(revert)}) — record the row as "failed, reverted" citing that revert commit`), reverted.out);
});

test("check: a failed round must sit behind two commits and cite the revert", (t) => {
  const dir = repo(t);
  const attempt = commit(dir, "mabb #1: bad idea");
  const failed = { angle: "failed, reverted — bad idea", evidence: "node --test 0/1" };
  writeLedger(dir, ledgerText([row(1, short(attempt), failed)]));
  const neverReverted = check(dir);
  assert.equal(neverReverted.code, 1);
  assert.match(neverReverted.out, /row #1 is "failed, reverted" but there is no `mabb #1: revert` commit — the red change may still be in the tree/);
  const revert = commit(dir, "mabb #1: revert");
  writeLedger(dir, ledgerText([row(1, short(attempt), failed)]));
  const citesAttempt = check(dir);
  assert.equal(citesAttempt.code, 1);
  assert.match(citesAttempt.out, new RegExp(`row #1 is "failed, reverted" and must cite the revert commit ${short(revert)}, not ${short(attempt)}`));
  writeLedger(dir, ledgerText([row(1, revert, failed)]));
  const ok = check(dir);
  assert.equal(ok.code, 0, ok.out);
});

test("check: round commits are recognised with or without a conventional prefix", (t) => {
  const dir = repo(t);
  const prefixed = commit(dir, "fix(wa): mabb #1 total line counts failures");
  writeLedger(dir, ledgerText([row(1, short(prefixed))]));
  const ok = check(dir);
  assert.equal(ok.code, 0, ok.out);
  const other = repo(t);
  commit(other, "mabb: ignore the ledger");
  commit(other, "docs: follow-up to mabb #1");
  commit(other, 'Revert "mabb #2: never recorded by this matcher"');
  const ignored = check(other);
  assert.equal(ignored.code, 0, ignored.out);
  assert.match(ignored.out, /none yet — this is round 1/);
});

test("check: round commits on other branches count too", (t) => {
  const dir = repo(t);
  git(dir, "switch", "-q", "-c", "feature");
  commit(dir, "mabb #1: on a branch");
  git(dir, "switch", "-q", "-");
  const result = check(dir);
  assert.equal(result.code, 1);
  assert.match(result.out, /this repository already holds mabb round commits \(#1\) but has no ledger/);
});

test("check: git mode stops at anything but a repository root", (t) => {
  const dir = repo(t);
  mkdirSync(path.join(dir, "sub"));
  const nested = check(path.join(dir, "sub"));
  assert.equal(nested.code, 4);
  assert.match(nested.out, /ledger: STOP — git mode runs at a repository root/);
  assert.match(nested.out, /is nested inside the repository .* — mabb runs at the repository root/);
  const notRepo = check(scratch(t));
  assert.equal(notRepo.code, 4);
  assert.match(notRepo.out, /is not a git repository \(/);
  const file = check(path.join(dir, "a.txt"));
  assert.equal(file.code, 2);
  assert.match(file.err, /git mode takes the repository root directory, got the file .* — a single file is no-git mode/);
});

test("check: the ledger must be ignored or tracked before any commit can sweep it in", (t) => {
  const dir = repo(t, { ignoreLedger: false });
  const open = check(dir);
  assert.equal(open.code, 1);
  assert.ok(open.out.includes(PRIVACY));
  appendFileSync(path.join(dir, ".gitignore"), ".agents/mabb/\n");
  assert.equal(check(dir).code, 0);
  const shared = repo(t, { ignoreLedger: false });
  writeLedger(shared, ledgerText([row(1, "lost")]));
  assert.equal(check(shared).code, 1);
  git(shared, "add", "-f", "--", ".agents/mabb/ledger.md");
  git(shared, "commit", "-q", "-m", "team shares the ledger");
  const tracked = check(shared);
  assert.equal(tracked.code, 0, tracked.out);
});

test("check: a legacy ledger exits 3 and still names the next round", (t) => {
  const dir = repo(t);
  const legacy = ["# mabb ledger — demo", "", "| # | date | dimension | angle | who feels it | change | commit | evidence |", "|---|------|-----------|-------|--------------|--------|--------|----------|", "| 1 | 2026-11-03 | microcopy | a | b | c | abc1234 | d |", "| 2 | 2026-11-03 | defaults | a | b | c | abc1235 | d |", "| 3 | 2026-11-03 | speed | a | b | c | abc1236 | d |", ""].join("\n");
  writeLedger(dir, legacy);
  const result = check(dir);
  assert.equal(result.code, 3);
  assert.match(result.out, /ledger: legacy format — convert it before any round work, once the repo gate and ledger privacy are settled; keep the old file as ledger\.v1\.md/);
  assert.match(result.out, /  how: keep #, date, dimension, angle and evidence; take files from the old change text; an id-less icebox entry takes the next free IB-n; keep only the latest Lenses used line; a one-line next-round hint/);
  assert.match(result.out, /next round: 4/);
});

test("check: a legacy ledger lists what each row's commit became", (t) => {
  const dir = repo(t);
  const alive = commit(dir, "mabb #2: still here");
  const other = commit(dir, "reworded before publication");
  const legacy = [
    "# mabb ledger — demo",
    "",
    "| # | date | dimension | angle | who feels it | change | commit | evidence |",
    "|---|---|---|---|---|---|---|---|",
    "| 1 | 2026-11-03 | microcopy | a | b | c | deadbee | d |",
    `| 2 | 2026-11-03 | defaults | a | b | c | ${short(alive)} | d |`,
    `| 3 | 2026-11-03 | defaults | a | b | c | ${short(other)} | d |`,
    "| 4 | 2026-11-03 | defaults | a | b | c | none (non-git) | d |",
    "",
  ].join("\n");
  writeLedger(dir, legacy);
  const result = check(dir);
  assert.equal(result.code, 3);
  assert.ok(result.out.includes("  - row #1 commit deadbee: gone — write `lost`"), result.out);
  assert.ok(result.out.includes(`  - row #2 commit ${short(alive)}: reachable and cites its round — keep the hash`), result.out);
  assert.ok(result.out.includes(`  - row #3 commit ${short(other)}: reachable as "reworded before publication" — write \`v1 ${short(other)}\``), result.out);
  assert.ok(result.out.includes("  - row #4 commit -: no commit cell — write `lost`"), result.out);
  assert.match(result.out, /a `lost` row is a record, not proof: when its change is missing from the tree too, write `change gone` in evidence and return its angle to the Backlog/);
});

test("check: a current-format ledger that lost its marker is told so, and nothing else", (t) => {
  const dir = repo(t);
  const hash = commit(dir, "mabb #1: first angle");
  writeLedger(dir, ledgerText([row(1, short(hash))]).replace(`${MARKER}\n`, ""));
  const result = check(dir);
  assert.equal(result.code, 1);
  assert.deepEqual(
    result.out.trim().split("\n"),
    ["ledger: FAIL — next round 2 (0 full rows), 1 finding", "  - the ledger is in the current format but its first line must be exactly `<!-- mabb-ledger v2 -->`"],
  );
});

test("check: format findings are listed under the next round", (t) => {
  const dir = repo(t);
  writeLedger(dir, ledgerText([row(1, "lost", { dimension: "automation/script caller" })]));
  const result = check(dir);
  assert.equal(result.code, 1);
  assert.match(result.out, /ledger: FAIL — next round 2 \(1 full row\), 1 finding/);
  assert.match(result.out, /  - row #1: dimension "automation\/script caller" is not a seed name/);
});

test("check: a directory where the ledger should be is misuse", (t) => {
  const dir = repo(t);
  mkdirSync(ledgerPath(dir), { recursive: true });
  const result = check(dir);
  assert.equal(result.code, 2);
  assert.match(result.err, /ledger: \.agents\/mabb\/ledger\.md is not a file/);
});

test("check: no-git mode reads the ledger next to a single file", (t) => {
  const dir = scratch(t);
  const file = path.join(dir, "AGENTS.md");
  writeFileSync(file, "# entry\n");
  writeLedger(dir, ledgerText([row(1, "no-git", { files: "AGENTS.md" })]));
  const result = check(file, "--no-git");
  assert.equal(result.code, 0, result.out);
  assert.match(result.out, /ledger: PASS — next round 2/);
});

test("check: no-git mode refuses hashes and wants the failed round's copies", (t) => {
  const dir = scratch(t);
  writeLedger(dir, ledgerText([row(1, "deadbee")]));
  const hashed = check(dir, "--no-git");
  assert.equal(hashed.code, 1);
  assert.match(hashed.out, /row #1: commit must be "no-git" in no-git mode, got "deadbee"/);
  writeLedger(dir, ledgerText([row(1, "no-git", { angle: "failed, reverted — bad idea" })]));
  const missing = check(dir, "--no-git");
  assert.equal(missing.code, 1);
  assert.match(missing.out, /row #1 is "failed, reverted" but \.agents\/mabb\/failed\/1\/ is missing/);
  mkdirSync(path.join(dir, ".agents", "mabb", "failed", "1"), { recursive: true });
  const kept = check(dir, "--no-git");
  assert.equal(kept.code, 0, kept.out);
});

test("check: misuse exits 2 with the usage text", (t) => {
  const dir = scratch(t);
  assert.equal(run("check").code, 2);
  assert.match(run("check").err, /--target is required/);
  assert.equal(run("polish", "--target", dir).code, 2);
  assert.match(run("polish", "--target", dir).err, /unknown command "polish"/);
  assert.equal(run().code, 2);
  assert.match(check(path.join(dir, "nowhere")).err, /target not found/);
  assert.equal(run("check", "--target").code, 2);
  assert.equal(run("check", "--target", dir, "--git").code, 2);
  assert.match(run("check", "--target", dir, "--git").err, /unknown option --git/);
  assert.match(run().err, /exit codes: 0 pass, 1 findings to repair, 2 misuse, 3 legacy ledger, 4 gate \(stop\)/);
});
