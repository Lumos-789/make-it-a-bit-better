import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CAPS } from "../scripts/ledger-format.mjs";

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

function bigRepo(t, fillers) {
  const dir = scratch(t);
  const who = "author mabb test <t@example.com> 1700000000 +0000\ncommitter mabb test <t@example.com> 1700000000 +0000\n";
  const subject = "mabb #1: first angle";
  let stream = `reset refs/heads/main\ncommit refs/heads/main\nmark :1\n${who}data ${subject.length}\n${subject}\nM 100644 inline a.txt\ndata 4\none\n`;
  for (let index = 2; index <= fillers + 1; index += 1) {
    const filler = `filler ${index}`;
    stream += `commit refs/heads/main\nmark :${index}\n${who}data ${filler.length}\n${filler}\nfrom :${index - 1}\n`;
  }
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "mabb test");
  const imported = spawnSync("git", ["-c", "commit.gpgsign=false", "-C", dir, "fast-import", "--quiet"], { input: stream, encoding: "utf8" });
  assert.equal(imported.status, 0, imported.stderr);
  writeFileSync(path.join(dir, ".gitignore"), ".agents/mabb/\n");
  return { dir, first: git(dir, "rev-list", "--max-parents=0", "--all") };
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

test("check: a repository with more history than one default buffer of hashes still passes", (t) => {
  const { dir, first } = bigRepo(t, 26000);
  assert.ok(Number(git(dir, "rev-list", "--all", "--count")) >= 26000);
  writeLedger(dir, ledgerText([row(1, short(first))]));
  const result = check(dir);
  assert.equal(result.code, 0, result.err || result.out);
  assert.match(result.out, /ledger: PASS — next round 2 \(1 full row\)/);
});

test("check: an unexpected error is one line on stderr and exit 4, never a crash", { skip: process.platform === "win32" ? "needs POSIX file modes" : process.getuid?.() === 0 ? "root reads a mode-000 file anyway" : false }, (t) => {
  const dir = repo(t);
  writeLedger(dir, ledgerText([row(1, "lost")]));
  chmodSync(ledgerPath(dir), 0o000);
  const result = check(dir);
  assert.equal(result.code, 4);
  assert.equal(result.out, "");
  assert.match(result.err, /^ledger: internal error — EACCES: permission denied, open /);
  assert.equal(result.err.trim().split("\n").length, 1);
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

test("check: files must add up to the files its commit changed", (t) => {
  const dir = repo(t);
  const files = ["a.txt", "b.txt", "c.txt", "d.txt", "e.txt"];
  for (const file of files) appendFileSync(path.join(dir, file), "round 1\n");
  git(dir, "add", "--", ...files);
  git(dir, "commit", "-q", "-m", "mabb #1: five files", "-m", "who feels it: daily users\nevidence: node --test 1/1");
  const hash = short(git(dir, "rev-parse", "HEAD"));
  const result = (cell) => {
    writeLedger(dir, ledgerText([row(1, hash, { files: cell })]));
    return check(dir);
  };
  assert.match(result("a.txt, b.txt, c.txt +2").out, /ledger: PASS — next round 2/);
  assert.match(result("a.txt, b.txt +3").out, /ledger: PASS — next round 2/);
  const findingsOf = (cell) => {
    const mismatch = result(cell);
    assert.equal(mismatch.code, 1, cell);
    return mismatch.out.trim().split("\n").slice(1);
  };
  const count = (stands) => `  - row #1: files stands for ${stands} files, but commit ${hash} changed 5 — list what the commit changed; more than four: list three, then \` +N\``;
  assert.deepEqual(findingsOf("a.txt, b.txt, c.txt +9"), [count(12)]);
  assert.deepEqual(findingsOf("a.txt, b.txt, c.txt +1"), [count(4)]);
  assert.deepEqual(findingsOf("a.txt, b.txt"), [count(2)]);
  assert.deepEqual(findingsOf("a.txt, b.txt, c.txt +0"), ['  - row #1: "+0" leaves no file out — list every file, or write how many are left out', count(3)]);
  assert.deepEqual(findingsOf("a.txt, a.txt, a.txt +2"), ["  - row #1: files lists a file twice"]);
  const few = repo(t);
  const single = short(commit(few, "mabb #1: one file"));
  writeLedger(few, ledgerText([row(1, single, { files: "a.txt +1" })]));
  assert.match(check(few).out, /row #1: files stands for 2 files, but commit \w+ changed 1 — /);
  writeLedger(few, ledgerText([row(1, single)]));
  assert.equal(check(few).code, 0);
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

test("check: a revert made with a plain git revert is reported, with the subject to reword it to", (t) => {
  const dir = repo(t);
  commit(dir, "mabb #1: bad idea");
  git(dir, "revert", "--no-edit", "HEAD");
  const plain = short(git(dir, "rev-parse", "HEAD"));
  const failed = { angle: "failed, reverted — bad idea", evidence: "node --test 0/1" };
  writeLedger(dir, ledgerText([row(1, plain, failed)]));
  const result = check(dir);
  assert.equal(result.code, 1);
  assert.deepEqual(result.out.trim().split("\n").slice(1), [
    '  - row #1 is "failed, reverted" but there is no `mabb #1: revert` commit — the red change may still be in the tree; a revert committed with a plain `git revert` carries a `Revert "…"` subject instead: reword it to `mabb #1: revert`',
  ]);
  git(dir, "commit", "-q", "--amend", "-m", "mabb #1: revert");
  writeLedger(dir, ledgerText([row(1, short(git(dir, "rev-parse", "HEAD")), failed)]));
  assert.equal(check(dir).code, 0, check(dir).out);
});

test("check: a reverted round is only recorded as failed, reverted", (t) => {
  const dir = repo(t);
  const attempt = commit(dir, "mabb #1: add tooltip");
  const revert = commit(dir, "mabb #1: revert");
  const finding = new RegExp(`row #1: round #1 was reverted \\(${short(revert)} "mabb #1: revert"\\) but the row does not say "failed, reverted" — a reverted round never landed: write the angle as \`failed, reverted — <angle>\` and cite the revert commit`);
  for (const [cell, angle] of [
    [short(attempt), "add tooltip"],
    [short(revert), "add tooltip"],
    [short(revert), "Failed, reverted — add tooltip"],
    [short(attempt), "failed & reverted — add tooltip"],
  ]) {
    writeLedger(dir, ledgerText([row(1, cell, { angle })]));
    const result = check(dir);
    assert.equal(result.code, 1, `${angle} / ${cell}: ${result.out}`);
    assert.ok(finding.test(result.out), result.out);
  }
  writeLedger(dir, ledgerText([row(1, revert, { angle: "failed, reverted — add tooltip" })]));
  assert.equal(check(dir).code, 0, check(dir).out);
});

test("check: a failed row whose revert was rewritten is pointed at the new revert", (t) => {
  const dir = repo(t);
  commit(dir, "mabb #1: bad idea");
  commit(dir, "mabb #1: revert");
  const stale = git(dir, "rev-parse", "HEAD");
  git(dir, "commit", "-q", "--amend", "-m", "mabb #1: revert", "-m", "still red");
  const current = git(dir, "rev-parse", "HEAD");
  const failed = { angle: "failed, reverted — bad idea", evidence: "node --test 0/1" };
  writeLedger(dir, ledgerText([row(1, short(stale), failed)]));
  const moved = check(dir);
  assert.equal(moved.code, 1);
  assert.match(moved.out, new RegExp(`row #1: commit ${short(stale)} is gone \\(history rewritten\\) but round #1 now lives at ${short(current)} "mabb #1: revert" — update the cell to that hash`));
  writeLedger(dir, ledgerText([row(1, short(current), failed)]));
  assert.equal(check(dir).code, 0, check(dir).out);
});

test("check: a rewritten round is still found when a tracked ledger moved with it", (t) => {
  const dir = repo(t, { ignoreLedger: false });
  const base = git(dir, "rev-parse", "HEAD");
  commit(dir, "mabb #1: first angle");
  const attempt = git(dir, "rev-parse", "HEAD");
  writeLedger(dir, ledgerText([row(1, short(attempt))]));
  git(dir, "add", "-f", "--", ".agents/mabb/ledger.md");
  git(dir, "commit", "-q", "-m", "mabb #1: ledger");
  const ledgerCommit = git(dir, "rev-parse", "HEAD");
  git(dir, "switch", "-q", "-c", "rewrite", base);
  commit(dir, "new base", "", "b.txt");
  git(dir, "cherry-pick", attempt, ledgerCommit);
  const moved = git(dir, "rev-parse", "HEAD~1");
  git(dir, "branch", "-D", "main");
  const result = check(dir);
  assert.equal(result.code, 1);
  assert.match(result.out, new RegExp(`row #1: commit ${short(attempt)} is gone \\(history rewritten\\) but round #1 now lives at ${short(moved)} "mabb #1: first angle" — update the cell to that hash`));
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
  const how = /^  how: (.+)$/m.exec(result.out)?.[1] ?? "";
  assert.match(how, new RegExp(`keep # and date; write every dimension as a seed name \\(other when none fits\\); cut angle and evidence to ${CAPS.angle} characters each; take files from the commit a row keeps \\(\`v1 <hash>\` included\\) with \`git -c core\\.quotePath=false show --name-only --format= <hash>\`, ${CAPS.files} characters at most \\(more than four files: list three, or fewer to fit, then \` \\+N\`; no comma before it: \`a, b, c \\+2\`\\), and from the old change text \\(${CAPS.files} at most\\) when the row becomes \`lost\` — a row whose change cell says \`failed, reverted\` keeps those words in front of its angle and lists its revert commit's files instead \\(the old text once that commit is gone\\); keep the latest ${CAPS.fullRowsKept} rows as full rows and fold the older ones into Archive lines \\(the first section\\); rebuild Dimensions touched from the landed kept rows' seed names; an id-less icebox entry takes the next free IB-n, so it moves below the numbered ones \\(ideas up to ${CAPS.iceboxText} characters\\); keep only the latest Lenses used line, naming lenses as the pool does; a one-line next-round hint \\(${CAPS.nextRound} at most\\)`));
  assert.match(result.out, /next round: 4/);
});

test("check: a legacy ledger converted the way exit 3 spells out passes", (t) => {
  const dir = repo(t);
  const long = (tag) => `${tag} the checkout so that someone on a phone in the middle of paying sees what went wrong and can continue`;
  const roundCommit = (subject, files) => {
    for (const file of files) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      appendFileSync(path.join(dir, file), `${subject}\n`);
    }
    git(dir, "add", "--", ...files);
    git(dir, "commit", "-q", "-m", subject);
    return short(git(dir, "rev-parse", "HEAD"));
  };
  const alive = new Map([
    [5, roundCommit(`mabb #5: ${long("round 5: fix")}`, ["src/cart.js"])],
    [10, roundCommit(`mabb #10: ${long("round 10: fix")}`, Array.from({ length: 5 }, (_, index) => `src/features/checkout-step-10/part-${index}.component.tsx`))],
  ]);
  commit(dir, "mabb #12: bad idea");
  alive.set(12, short(commit(dir, "mabb #12: revert")));
  alive.set(13, roundCommit("reworded before publication", ["src/summary.js"]));
  alive.set(14, roundCommit(`mabb #14: ${long("round 14: fix")}`, ["docs/说明.md"]));
  const legacyRows = Array.from({ length: 14 }, (_, index) => {
    const n = index + 1;
    const failed = n === 12;
    return {
      n,
      date: `2026-11-${String((n % 28) + 1).padStart(2, "0")}`,
      dimension: ["error-messages", "microcopy", "velocity"][n % 3],
      angle: long(`round ${n}: fix`),
      files: failed ? "failed, reverted" : long(`change ${n}`),
      commit: alive.get(n) ?? (n === 11 ? "none (non-git)" : `abc${String(n).padStart(4, "0")}`),
      evidence: long(`pytest ${n}`),
    };
  });
  writeLedger(
    dir,
    [
      "# mabb ledger — demo",
      "",
      "| # | date | dimension | angle | who feels it | change | commit | evidence |",
      "|---|------|-----------|-------|--------------|--------|--------|----------|",
      ...legacyRows.map((item) => `| ${[item.n, item.date, item.dimension, item.angle, "daily users", item.files, item.commit, item.evidence].join(" | ")} |`),
      "",
      "## Dimensions touched",
      "- error-messages, microcopy — steer toward untouched ones",
      "",
      "## Next round",
      "- steer toward speed",
      "",
      "## Icebox (good, too big for one round)",
      "- (velocity) a board flip re-renders everything — it feels slow — M",
      "",
      "## Lenses used",
      "- #1: first-time-user, auditor",
      "- #14: picky daily user, maintainer in six months, auditor",
      "",
    ].join("\n"),
  );
  const legacy = check(dir);
  assert.equal(legacy.code, 3, legacy.out);
  const how = /^  how: (.+)$/m.exec(legacy.out)?.[1] ?? "";
  const phrases = ["80 characters", "seed name", `latest ${CAPS.fullRowsKept} rows`, "`v1 <hash>` included", "when the row becomes `lost`", "list three, or fewer to fit, then ` +N`", "`a, b, c +2`"];
  for (const phrase of phrases) assert.ok(how.includes(phrase), how);
  const command = /`(git [^`]*<hash>[^`]*)`/.exec(how)?.[1];
  assert.ok(command, how);
  const filesOfCommit = (cell) => {
    const args = command.split(" ").slice(1).map((arg) => (arg === "<hash>" ? cell.replace(/^v1 /, "") : arg));
    const paths = git(dir, ...args).split("\n");
    let listed = paths.length > 4 ? 3 : paths.length;
    const text = () => `${paths.slice(0, listed).join(", ")}${listed < paths.length ? ` +${paths.length - listed}` : ""}`;
    while (text().length > CAPS.files) listed -= 1;
    return text();
  };
  const commitCell = new Map(
    [...legacy.out.matchAll(/^  - row #(\d+) commit (\S+): (.+)$/gm)].map(([, n, hash, state]) => [
      Number(n),
      state.includes("keep the hash") ? hash : state.includes("write `v1 ") ? `v1 ${hash}` : "lost",
    ]),
  );
  assert.deepEqual(Object.fromEntries([...commitCell].filter(([n]) => n >= 5)), {
    5: alive.get(5),
    6: "lost",
    7: "lost",
    8: "lost",
    9: "lost",
    10: alive.get(10),
    11: "lost",
    12: alive.get(12),
    13: `v1 ${alive.get(13)}`,
    14: alive.get(14),
  });
  const seedOf = { "error-messages": "error messages & failure paths", microcopy: "microcopy", velocity: "other" };
  const cut = (text, cap) => text.slice(0, cap);
  const kept = legacyRows.slice(-CAPS.fullRowsKept);
  const older = legacyRows.slice(0, -CAPS.fullRowsKept);
  writeLedger(
    dir,
    [
      MARKER,
      "# mabb ledger — demo",
      "",
      HEAD,
      SEP,
      ...kept.map((item) => {
        const failed = item.files === "failed, reverted";
        const angle = failed ? cut(`failed, reverted — ${item.angle}`, CAPS.angle) : cut(item.angle, CAPS.angle);
        const cell = commitCell.get(item.n);
        const files = cell === "lost" ? cut(item.files, CAPS.files) : filesOfCommit(cell);
        return `| ${item.n} | ${item.date} | ${seedOf[item.dimension]} | ${angle} | ${cell} | ${files} | ${cut(item.evidence, CAPS.evidence)} |`;
      }),
      "",
      "## Archive",
      ...older.map((item) => `- #${item.n} ${item.date} ${seedOf[item.dimension]}: ${cut(item.angle, 40)}`),
      "",
      "## Dimensions touched",
      `- ${[...new Set(kept.filter((item) => item.files !== "failed, reverted").map((item) => seedOf[item.dimension]))].join(", ")}`,
      "",
      "## Next round",
      "- steer toward speed",
      "",
      "## Icebox (too big for one round)",
      "- IB-1 (other) a board flip re-renders everything — it feels slow — M",
      "",
      "## Lenses used",
      "- #14: picky daily user, maintainer in six months, auditor",
      "",
    ].join("\n"),
  );
  const converted = check(dir);
  assert.equal(converted.code, 0, converted.out);
  assert.match(converted.out, /ledger: PASS — next round 15 \(10 full rows, 4 archived\)/);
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

test("check: a date that is no real calendar day is a finding", (t) => {
  const dir = repo(t);
  const hash = short(commit(dir, "mabb #1: first angle"));
  const dated = (date) => ledgerText([row(1, hash).replace("2026-11-27", date)]);
  writeLedger(dir, dated("2026-99-99"));
  const result = check(dir);
  assert.equal(result.code, 1);
  assert.deepEqual(result.out.trim().split("\n").slice(1), ['  - row #1: date must be a real calendar date, got "2026-99-99"']);
  writeLedger(dir, dated("2024-02-29"));
  assert.equal(check(dir).code, 0, check(dir).out);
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

test("check: no-git mode still reads the ledger next to a single-file target that is gone, and names the folder it used", (t) => {
  const dir = scratch(t);
  const file = path.join(dir, "AGENTS.md");
  const gone = `ledger: target not found: ${file} — its folder ${dir} is used instead`;
  writeFileSync(file, "# entry\n");
  writeLedger(dir, ledgerText([row(1, "no-git", { files: "AGENTS.md" })]));
  renameSync(file, path.join(dir, "CLAUDE.md"));
  const result = check(file, "--no-git");
  assert.equal(result.code, 0, result.out);
  assert.equal(result.out.split("\n")[0], gone);
  assert.match(result.out, /\nledger: PASS — next round 2 \(1 full row\), \d+\/12000 bytes\n/);
  assert.match(check(file).err, /ledger: target not found: /);
  assert.match(check(path.join(dir, "nowhere", "AGENTS.md"), "--no-git").err, /ledger: target not found: /);
  assert.match(check(dir, "--no-git").out, /^ledger: PASS — next round 2/);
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

test("each command refuses the options that are not its own, before it does anything", (t) => {
  const dir = scratch(t);
  writeFileSync(path.join(dir, "a.txt"), "a\n");
  assert.equal(run("backup", "--target", dir, "--round", "1", "--", "a.txt").code, 0);
  writeFileSync(path.join(dir, "a.txt"), "edited\n");
  for (const [args, message] of [
    [["check", "--target", dir, "--round", "1"], "check takes no --round"],
    [["check", "--target", dir, "--no-git", "stray.txt"], "check takes no file arguments (stray.txt)"],
    [["check", "--target", dir, "--", "stray.txt"], "check takes no file arguments (stray.txt)"],
    [["fail", "--target", dir, "--round", "1", "--no-git"], "fail takes no --no-git"],
    [["fail", "--target", dir, "--round", "1", "stray.txt"], "fail takes no file arguments (stray.txt)"],
    [["fail", "--target", dir, "--round", "1", "--", "a.txt"], "fail takes no file arguments (a.txt)"],
    [["backup", "--target", dir, "--round", "1", "--no-git", "--", "a.txt"], "backup takes no --no-git"],
  ]) {
    const result = run(...args);
    assert.equal(result.code, 2, args.join(" "));
    assert.ok(result.err.startsWith(`ledger: ${message}\nusage:\n  node scripts/ledger.mjs check`), result.err);
    assert.equal(result.out, "");
  }
  assert.equal(readFileSync(path.join(dir, "a.txt"), "utf8"), "edited\n");
  assert.equal(existsSync(path.join(dir, ".agents", "mabb", "backup")), true);
});
