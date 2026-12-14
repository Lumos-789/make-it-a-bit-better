import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { BUDGET_BYTES, CAPS, MARKER, parseSkillVocab, validateLedger } from "../scripts/ledger-format.mjs";

const VOCAB = {
  seeds: ["error messages & failure paths", "microcopy", "defaults", "speed (felt and real)", "docs & examples"],
  lenses: ["first-time user", "picky daily user", "maintainer in six months", "auditor", "accessibility user", "automation/script caller"],
};
const HEAD = "| # | date | dimension | angle | commit | files | evidence |";
const SEP = "|---|------|-----------|-------|--------|-------|----------|";
const LENSES = "- #1: first-time user, picky daily user, auditor";

function row(n, over = {}) {
  const cell = {
    date: "2026-11-03",
    dimension: "error messages & failure paths",
    angle: `angle ${n}`,
    commit: "8b72d2ce",
    files: "src/a.py",
    evidence: "pytest 41 green",
    ...over,
  };
  return `| ${n} | ${cell.date} | ${cell.dimension} | ${cell.angle} | ${cell.commit} | ${cell.files} | ${cell.evidence} |`;
}

const many = (value) => (Array.isArray(value) ? value : [value]);

function ledger(over = {}) {
  const {
    rows = [row(1)],
    archive = null,
    backlog = null,
    dimensions = "- error messages & failure paths",
    next = "- steer toward speed",
    icebox = null,
    lenses = LENSES,
    head = [MARKER, "# mabb ledger — demo", ""],
    extra = [],
  } = over;
  const lines = [...head, HEAD, SEP, ...rows, ""];
  if (archive) lines.push("## Archive", ...many(archive), "");
  if (backlog) lines.push("## Backlog (ranked; keep the top 8)", ...many(backlog), "");
  lines.push("## Dimensions touched", ...many(dimensions), "", "## Next round", ...many(next), "");
  if (icebox) lines.push("## Icebox (too big for one round)", ...many(icebox), "");
  lines.push("## Lenses used", ...many(lenses), "", ...extra);
  return lines.join("\n");
}

function findings(text) {
  return validateLedger(text, VOCAB).findings;
}

function clean(text) {
  assert.deepEqual(findings(text), []);
}

function has(text, pattern) {
  const found = findings(text).filter((finding) => pattern.test(finding));
  assert.ok(found.length > 0, `expected a finding matching ${pattern}, got ${JSON.stringify(findings(text))}`);
}

function only(text, pattern) {
  const found = findings(text);
  assert.equal(found.length, 1, `expected exactly one finding, got ${JSON.stringify(found)}`);
  assert.match(found[0], pattern);
}

test("a well-formed ledger passes and exposes the next round", () => {
  const result = validateLedger(ledger(), VOCAB);
  assert.deepEqual(result.findings, []);
  assert.equal(result.legacy, false);
  assert.equal(result.unmarked, false);
  assert.equal(result.nextRound, 2);
  assert.equal(result.rows.length, 1);
  assert.deepEqual(result.rows[0].files, ["src/a.py"]);
  assert.equal(result.rows[0].failed, false);
  assert.equal(result.rows[0].legacy, false);
  assert.equal(result.rows[0].overflow, 0);
});

test("a file without the v2 marker is reported as legacy with its next round", () => {
  const legacy = `# mabb ledger — demo\n\n| # | date | dimension | angle | who feels it | change | commit | evidence |\n|---|---|---|---|---|---|---|---|\n| 1 | 2026-11-03 | error-messages | a | b | c | abc1234 | d |\n| 2 | 2026-11-04 | defaults | a | b | c | abc1235 | d |\n`;
  const result = validateLedger(legacy, VOCAB);
  assert.equal(result.legacy, true);
  assert.equal(result.nextRound, 3);
});

test("the marker must be the first line, and a current-format ledger that lost it is not called legacy", () => {
  const markerOnLineTwo = validateLedger(ledger().replace(`${MARKER}\n`, `# mabb ledger — demo\n${MARKER}\n`), VOCAB);
  assert.equal(markerOnLineTwo.legacy, false);
  assert.deepEqual(markerOnLineTwo.findings, ["the ledger is in the current format but its first line must be exactly `<!-- mabb-ledger v2 -->`"]);
  const unmarked = validateLedger(ledger({ head: ["# mabb ledger — demo", ""] }), VOCAB);
  assert.equal(unmarked.legacy, false);
  assert.equal(unmarked.unmarked, true);
  assert.deepEqual(unmarked.findings, ["the ledger is in the current format but its first line must be exactly `<!-- mabb-ledger v2 -->`"]);
  assert.equal(unmarked.nextRound, 2);
});

test("table header and cell count are enforced", () => {
  only(ledger().replace(HEAD, "| # | date | dimension | angle | commit |"), /table header must be/);
  only(ledger({ rows: ["| 1 | 2026-11-03 | microcopy | only five | 8b72d2ce |"] }), /table row needs 7 cells, got 5/);
  only(ledger({ head: [MARKER, "loose prose", "# mabb ledger — demo", ""] }), /unexpected line before the first section — "loose prose"/);
});

test("row cells are validated", () => {
  has(ledger({ rows: [row(1, { date: "2026-11-3" })] }), /row #1: date must be YYYY-MM-DD, got "2026-11-3"/);
  has(ledger({ rows: [row(1, { dimension: "consistency (report contract)" })] }), /row #1: dimension "consistency \(report contract\)" is not a seed name/);
  only(ledger({ rows: [row(1, { angle: "  " })] }), /row #1: angle is empty/);
  only(ledger({ rows: [row(1, { angle: "x".repeat(81) })] }), new RegExp(`row #1: angle is 81 chars, at most ${CAPS.angle}`));
  clean(ledger({ rows: [row(1, { angle: "x".repeat(80) })] }));
  has(ledger({ rows: [row(1, { commit: "8b72d2" })] }), /row #1: commit must be a 7–40 char hash, "v1 <hash>", "lost" or "no-git", got "8b72d2"/);
  has(ledger({ rows: [row(1, { files: "" })] }), /row #1: files is empty/);
  only(ledger({ rows: [row(1, { files: "x".repeat(121) })] }), /row #1: files is 121 chars, at most 120/);
  has(ledger({ rows: [row(1, { evidence: "" })] }), /row #1: evidence is empty/);
  only(ledger({ rows: [row(1, { evidence: "x".repeat(81) })] }), /row #1: evidence is 81 chars, at most 80/);
  has(ledger({ rows: ["| 01 | 2026-11-03 | microcopy | a | 8b72d2ce | f | e |"] }), /the first cell is the round number/);
});

test("seed and lens names are accepted with or without their parenthetical, in any case", () => {
  clean(ledger({ rows: [row(1, { dimension: "microcopy (labels, buttons, tooltips)" })] }));
  clean(ledger({ rows: [row(1, { dimension: "Other" })] }));
  clean(ledger({ rows: [row(1, { dimension: "other" })] }));
  clean(ledger({ lenses: "- #1: first-time user (day one), auditor, accessibility user" }));
  clean(ledger({ dimensions: "- Microcopy, defaults" }));
  has(ledger({ dimensions: "- microcopy, microcopy (labels)" }), /Dimensions touched: "microcopy \(labels\)" is listed twice/);
});

test("commit cell accepts lost, no-git and a v1 hash; an overflow count is parsed off files", () => {
  for (const commit of ["lost", "no-git", "8b72d2ce", "8b72d2ce8b72d2ce8b72d2ce8b72d2ce8b72d2ce"]) {
    clean(ledger({ rows: [row(1, { commit })] }));
  }
  const imported = validateLedger(ledger({ rows: [row(1, { commit: "v1 8b72d2ce" })] }), VOCAB);
  assert.deepEqual(imported.findings, []);
  assert.equal(imported.rows[0].commit, "8b72d2ce");
  assert.equal(imported.rows[0].legacy, true);
  has(ledger({ rows: [row(1, { commit: "v1 deadbeefz" })] }), /row #1: commit must be a 7–40 char hash, "v1 <hash>"/);
  const result = validateLedger(ledger({ rows: [row(1, { files: "docs/a.md, docs/b.md, docs/c.md +2" })] }), VOCAB);
  assert.deepEqual(result.findings, []);
  assert.deepEqual(result.rows[0].files, ["docs/a.md", "docs/b.md", "docs/c.md"]);
  assert.equal(result.rows[0].overflow, 2);
  clean(ledger({ rows: [row(1, { files: "docs/a.md, docs/b.md +3" })] }));
});

test("an overflow count names files left out, and every listed file is named once", () => {
  only(ledger({ rows: [row(1, { files: "src/a.py, src/b.py, src/c.py +0" })] }), /row #1: "\+0" leaves no file out — list every file, or write how many are left out/);
  only(ledger({ rows: [row(1, { files: "src/a.py, src/a.py" })] }), /row #1: files lists a file twice/);
  only(ledger({ rows: [row(1, { files: "src/a.py, , src/b.py" })] }), /row #1: files has an empty item/);
  only(ledger({ rows: [row(1, { files: "src/a.py, src/b.py, src/c.py, +2" })] }), /row #1: files has an empty item/);
});

test("a date must be a real calendar day, in the table and in the Archive", () => {
  const ten = Array.from({ length: 10 }, (_, index) => row(index + 3));
  const archive = ["- #1 2026-11-03 error messages & failure paths: ledger template", "- #2 2026-11-03 microcopy"];
  const lenses = "- #12: auditor, accessibility user, automation/script caller";
  const unreal = (date) => `date must be a real calendar date, got "${date}"`;
  for (const date of ["2026-99-99", "2026-13-01", "2026-11-00", "2026-11-32", "2026-02-30", "2026-04-31", "2026-02-29", "0000-01-01"]) {
    only(ledger({ rows: [row(1, { date })] }), new RegExp(`row #1: ${unreal(date)}`));
  }
  for (const date of ["2024-02-29", "2000-02-29", "2026-12-14"]) clean(ledger({ rows: [row(1, { date })] }));
  only(ledger({ rows: ten, archive: [`- #1 2026-99-99 error messages & failure paths: ledger template`, archive[1]], lenses }), /Archive #1: date must be a real calendar date, got "2026-99-99"/);
  only(ledger({ rows: ten, archive: ["- #1..#2 2026-99-99..2026-11-04: ledger template"], lenses }), /Archive range #1..#2: date must be a real calendar date, got "2026-99-99"/);
  only(ledger({ rows: ten, archive: ["- #1..#2 2026-11-03..2026-11-32: ledger template"], lenses }), /Archive range #1..#2: date must be a real calendar date, got "2026-11-32"/);
  clean(ledger({ rows: ten, archive, lenses }));
});

test("round numbers run 1..N without gaps or repeats", () => {
  has(ledger({ rows: [row(1), row(3)] }), /round numbers must run 1\.\.N — #2 has neither a row nor an Archive line/);
  has(ledger({ rows: [row(1), row(1)] }), /round #1 is recorded more than once/);
  has(ledger({ rows: [row(1), row(1)] }), /table rows must ascend by round number — #1 follows #1/);
  only(ledger({ rows: [row(2), row(1)] }), /table rows must ascend by round number — #1 follows #2/);
  only(ledger({ rows: [row(2)] }), /round numbers must run 1\.\.N — #1 has neither a row nor an Archive line/);
});

test("an empty table is a valid ledger before the first round", () => {
  const text = ledger({
    rows: [],
    dimensions: "- none",
    next: "- stalled 2026-11-27: two consecutive thin brainstorms, icebox held no slice — widen toward cost",
    lenses: "- #1: auditor, accessibility user, automation/script caller",
  });
  const result = validateLedger(text, VOCAB);
  assert.deepEqual(result.findings, []);
  assert.equal(result.nextRound, 1);
});

test("Archive lines fold older rounds and must stay older than the full rows", () => {
  const ten = Array.from({ length: 10 }, (_, index) => row(index + 3));
  const lenses = "- #12: auditor, accessibility user, automation/script caller";
  const archive = ["- #1 2026-11-03 error messages & failure paths: ledger template", "- #2 2026-11-03 microcopy"];
  const ok = validateLedger(ledger({ rows: ten, archive, lenses }), VOCAB);
  assert.deepEqual(ok.findings, []);
  assert.equal(ok.nextRound, 13);
  assert.deepEqual(ok.archiveNs, [1, 2]);
  has(ledger({ rows: ten, archive: ["- wrote it wrongly", archive[1]], lenses }), /Archive line must be "- #N YYYY-MM-DD dimension: keyword" or a range "- #a\.\.#b <first date>\.\.<last date>: note" — "wrote it wrongly"/);
  has(ledger({ rows: ten, archive: ["- #1 2026-11-03 velocity: not a seed name", archive[1]], lenses }), /Archive #1: dimension "velocity" is not a seed name/);
  only(ledger({ rows: ten, archive: [archive[1], archive[0]], lenses }), /Archive must climb by round number without overlap — #1 follows one ending at #2/);
  has(ledger({ rows: ten, archive: [archive[0], "- #3 2026-11-03 microcopy"], lenses }), /Archive reaches #3 but full rows go back to #3/);
  const seven = Array.from({ length: 7 }, (_, index) => row(index + 3));
  has(ledger({ rows: seven, archive, lenses: "- #9: auditor, accessibility user, automation/script caller" }), /Archive is in use but only 7 full rows remain — keep the latest 10/);
  has(ledger({ rows: ten, archive: [`- #1 2026-11-03 microcopy: ${"k".repeat(90)}`, archive[1]], lenses }), /Archive line for #1 is \d+ chars, at most 100/);
});

test("the oldest Archive lines can fold into one range line", () => {
  const ten = Array.from({ length: 10 }, (_, index) => row(index + 3));
  const lenses = "- #12: auditor, accessibility user, automation/script caller";
  const range = "- #1..#2 2026-11-03..2026-11-04: ledger template, microcopy";
  const ok = validateLedger(ledger({ rows: ten, archive: [range], lenses }), VOCAB);
  assert.deepEqual(ok.findings, []);
  assert.deepEqual(ok.archiveNs, [1, 2]);
  has(ledger({ rows: ten, archive: ["- #2..#1 2026-11-03..2026-11-03: oops"], lenses }), /Archive range #2\.\.#1 runs backwards/);
  has(ledger({ rows: ten, archive: [range, "- #2 2026-11-04 microcopy"], lenses }), /Archive must climb by round number without overlap — #2 follows one ending at #2/);
  has(ledger({ rows: ten, archive: [`- #1..#2 2026-11-03..2026-11-04: ${"n".repeat(81)}`], lenses }), /Archive range #1\.\.#2: note is 81 chars, at most 80/);
  has(ledger({ rows: ten, archive: [`- #1..#2 2026-11-03..2026-11-04: ${"n".repeat(60)} ${"x".repeat(40)}`], lenses }), /Archive range #1\.\.#2 is \d+ chars, at most 100/);
});

test("Backlog ids follow rank, entries carry a dimension, a cost and the round they date from", () => {
  const backlog = ["- B-1 (microcopy) README says when to use the CLI vs MCP — S — since #1", "- B-2 (defaults) build infers the sole change — M — since #1"];
  const result = validateLedger(ledger({ backlog }), VOCAB);
  assert.deepEqual(result.findings, []);
  assert.equal(result.backlog[1].id, "B-2");
  assert.equal(result.backlog[1].since, 1);
  has(ledger({ backlog: ["- B-1 (microcopy) no cost or round"] }), /Backlog line must be "- B-n \(dimension\) idea — S\|M\|L — since #k"/);
  has(ledger({ backlog: ["- B-1 (microcopy) a — S — since #1", "- B-3 (defaults) b — S — since #1"] }), /Backlog ids follow rank — B-1 is the top entry, then B-2, B-3, … \(B-3 sits at position 2\)/);
  has(ledger({ backlog: ["- B-3 (microcopy) a — S — since #1", "- B-1 (defaults) b — S — since #1", "- B-2 (defaults) c — S — since #1"] }), /\(B-3 sits at position 1\)/);
  clean(ledger({ backlog: ["- B-1 (microcopy) a — S — since #2"] }));
  only(ledger({ backlog: ["- B-1 (microcopy) a — S — since #3"] }), /B-1: "since #3" is ahead of the round being brainstormed \(#2\)/);
  clean(ledger({ rows: [], dimensions: "- none", backlog: ["- B-1 (microcopy) a — S — since #0"] }));
  has(ledger({ backlog: ["- B-1 (velocity) a — S — since #1"] }), /B-1: dimension "velocity" is not a seed name/);
  clean(ledger({ backlog: ["- B-1 (speed) a — S — since #0"] }));
  has(ledger({ backlog: [`- B-1 (microcopy) ${"i".repeat(121)} — S — since #1`] }), /B-1: idea is 121 chars, at most 120/);
  const nine = Array.from({ length: 9 }, (_, index) => `- B-${index + 1} (microcopy) idea ${index} — S — since #1`);
  only(ledger({ backlog: nine }), new RegExp(`Backlog holds 9 entries, at most ${CAPS.backlogEntries} — keep the top 8`));
});

test("optional sections accept none and reject stray lines", () => {
  clean(ledger({ backlog: ["- none"], icebox: ["- none"] }));
  only(ledger({ backlog: ["pick it up later"] }), /section "## Backlog": every line must be a "- " bullet — "pick it up later"/);
  only(ledger({ lenses: [LENSES, "loose prose"] }), /section "## Lenses used": every line must be a "- " bullet — "loose prose"/);
});

test("Dimensions touched lists seed names once", () => {
  clean(ledger({ dimensions: "- error messages & failure paths, defaults, other" }));
  clean(ledger({ dimensions: "- none" }));
  has(ledger({ dimensions: "- error messages & failure paths, defaults, defaults" }), /Dimensions touched: "defaults" is listed twice/);
  has(ledger({ dimensions: "- automation/script caller" }), /Dimensions touched: "automation\/script caller" is not a seed name/);
  only(ledger({ dimensions: ["- defaults", "- microcopy"] }), /exactly one "- " bullet, got 2/);
  only(ledger({ dimensions: [] }), /exactly one "- " bullet, got 0/);
});

test("Next round is exactly one short line, a stalled marker included", () => {
  clean(ledger({ next: "- stalled 2026-11-27: two consecutive thin brainstorms, icebox held no slice — widen toward cost" }));
  only(ledger({ next: ["- a", "- b"] }), /exactly one "- " bullet, got 2/);
  only(ledger({ next: `- ${"n".repeat(201)}` }), /Next round is 201 chars, at most 200/);
  only(ledger({ next: "- " }), /Next round: the hint is empty/);
});

test("Icebox ids ascend, never repeat, and stop at twelve entries", () => {
  const icebox = ["- IB-1 (speed) a board flip re-renders everything; needs a diff — M", "- IB-7 (docs & examples) a runnable sample change — L"];
  const result = validateLedger(ledger({ icebox }), VOCAB);
  assert.deepEqual(result.findings, []);
  assert.equal(result.icebox[1].remainderAfter, null);
  only(ledger({ icebox: ["- IB-1 (microcopy) a — M", "- IB-1 (microcopy) b — M"] }), /Icebox: IB-1 is out of order or repeated/);
  only(ledger({ icebox: ["- IB-1 (microcopy) no cost"] }), /Icebox line must be "- IB-n \(dimension\) idea — S\|M\|L"/);
  only(ledger({ icebox: [`- IB-1 (microcopy) ${"i".repeat(161)} — M`] }), /IB-1: idea is 161 chars, at most 160/);
  const thirteen = Array.from({ length: 13 }, (_, index) => `- IB-${index + 1} (microcopy) idea ${index} — M`);
  only(ledger({ icebox: thirteen }), new RegExp(`Icebox holds 13 entries, at most ${CAPS.iceboxEntries} — land a slice or drop the weakest`));
});

test("an icebox entry leaves only when the whole idea landed", () => {
  const idea = "a board flip re-renders everything";
  const entry = [`- IB-1 (speed) ${idea} — M`];
  const remainder = (k) => [`- IB-1 (speed) ${idea} — M — remainder after #${k}`];
  const lands = row(1, { angle: "board flip renders once [lands IB-1]" });
  const slices = (n) => row(n, { angle: `slice ${n} [slices IB-1]` });
  only(ledger({ icebox: entry, rows: [lands] }), /row #1 lands IB-1 but IB-1 is still in the Icebox — delete it/);
  clean(ledger({ rows: [lands] }));
  only(ledger({ rows: [slices(1)] }), /row #1 slices IB-1 but the Icebox has no IB-1 — rewrite the entry into what remains/);
  only(ledger({ icebox: entry, rows: [slices(1)] }), /IB-1: a slice landed in #1 but the entry is not marked "— remainder after #1"/);
  clean(ledger({ icebox: remainder(1), rows: [slices(1)] }));
  only(ledger({ icebox: remainder(1) }), /IB-1: marked "remainder after #1" but no row cites \[slices IB-1\]/);
  only(ledger({ icebox: remainder(9) }), /IB-1: "remainder after #9" — there is no round #9/);
});

test("a slice that was folded into Archive leaves its remainder marker valid", () => {
  const idea = "a board flip re-renders everything";
  const entry = (k) => [`- IB-1 (speed) ${idea} — M — remainder after #${k}`];
  const ten = Array.from({ length: 10 }, (_, index) => row(index + 3));
  const archive = ["- #1 2026-11-03 speed: board flip slice", "- #2 2026-11-03 microcopy"];
  const lenses = "- #13: auditor, accessibility user, automation/script caller";
  clean(ledger({ rows: ten, archive, icebox: entry(1), lenses }));
  only(ledger({ rows: ten, archive, icebox: entry(40), lenses }), /IB-1: "remainder after #40" — there is no round #40/);
  const again = row(12, { angle: "board flip diff [slices IB-1]" });
  only(ledger({ rows: [...ten.slice(0, 9), again], archive, icebox: entry(1), lenses }), /IB-1: marked "remainder after #1" but the latest slice of it landed in row #12/);
});

test("an idea may be sliced again, and its remainder may land later", () => {
  const idea = "a README section with worked examples";
  const entry = (k) => [`- IB-1 (docs & examples) ${idea} — M${k ? ` — remainder after #${k}` : ""}`];
  const first = row(1, { angle: "examples for punctuation [slices IB-1]" });
  const second = row(2, { angle: "examples for accents [slices IB-1]" });
  const rest = row(2, { angle: "the remaining examples [lands IB-1]" });
  clean(ledger({ icebox: entry(2), rows: [first, second] }));
  has(ledger({ icebox: entry(1), rows: [first, second] }), /IB-1: marked "remainder after #1" but the latest slice of it landed in row #2/);
  clean(ledger({ rows: [first, rest] }));
  only(ledger({ icebox: entry(1), rows: [first, rest] }), /row #2 lands IB-1 but IB-1 is still in the Icebox/);
});

test("a lands/slices tag must close the angle", () => {
  only(ledger({ rows: [row(1, { angle: "[slices IB-1] written up front" })] }), /row #1: \[lands IB-n\] \/ \[slices IB-n\] must be the last thing in the angle/);
});

test("a remainder marker in the wrong place is told where to go", () => {
  const slices = row(1, { angle: "accent example [slices IB-2]" });
  const marked = "- IB-2 (docs & examples) a README section with worked examples — remainder after #1 — M";
  only(ledger({ rows: [slices], icebox: [marked] }), /Icebox: the "— remainder after #1" marker must be the last thing on the line/);
  clean(ledger({ rows: [slices], icebox: ["- IB-2 (docs & examples) a README section with worked examples — M — remainder after #1"] }));
});

test("a dimension whose name contains a comma still fits the comma-separated list", () => {
  clean(ledger({ dimensions: "- speed (felt and real), defaults" }));
});

test("Lenses used is one line naming at least three pool lenses", () => {
  has(ledger({ lenses: "- #1: first-time user, picky daily user, competitor migrant" }), /Lenses used: "competitor migrant" is not in the lens pool \(a pool name, its parenthetical optional\)/);
  only(ledger({ lenses: "- #1: first-time user, picky daily user, picky daily user" }), /a lens is listed twice/);
  has(ledger({ lenses: "- #1: first-time user" }), /Lenses used: at least 3 lenses from the pool/);
  const six = "- #1: first-time user, picky daily user, maintainer in six months, auditor, accessibility user, automation/script caller";
  clean(ledger({ lenses: six }));
  has(ledger({ lenses: ["- #1: first-time user, auditor, accessibility user", "- #2: auditor, accessibility user, automation/script caller"] }), /Lenses used: exactly one bullet \(the latest brainstorm's lenses\), got 2/);
  only(ledger({ lenses: "- first-time user, auditor, accessibility user" }), /Lenses used must be "- #n: lens, lens, lens"/);
  only(ledger({ lenses: "- #3: first-time user, auditor, accessibility user" }), /Lenses used cites #3 — it must name the round just brainstormed \(1\.\.2\)/);
  clean(ledger({ lenses: "- #2: first-time user, auditor, accessibility user" }));
});

test("Lenses used takes at most the cap's worth of pool lenses", () => {
  const pool = [
    "first-time user",
    "picky daily user",
    "maintainer in six months",
    "competitor migrant",
    "constrained user",
    "auditor",
    "accessibility user",
    "automation/script caller",
  ];
  assert.ok(pool.length > CAPS.maxLenses, "the fixture pool must be wider than the cap");
  const brainstorm = (count) => validateLedger(ledger({ lenses: `- #1: ${pool.slice(0, count).join(", ")}` }), { ...VOCAB, lenses: pool });
  assert.deepEqual(brainstorm(CAPS.maxLenses).findings, []);
  assert.deepEqual(brainstorm(CAPS.maxLenses + 1).findings, [`Lenses used: at most ${CAPS.maxLenses} lenses`]);
});

test("sections are known, unique and ordered", () => {
  const moved = ledger({ backlog: ["- none"] }).replace("## Backlog (ranked; keep the top 8)\n- none\n\n", "").replace("## Lenses used", "## Backlog\n- none\n\n## Lenses used");
  only(moved, /sections out of order — expected Backlog → Dimensions touched → Next round → Lenses used/);
  only(ledger({ extra: ["## Fix batches", "- x"] }), /unknown section "## Fix batches" — only Archive, Backlog, Dimensions touched, Next round, Icebox, Lenses used/);
  only(ledger().replace("## Next round\n- steer toward speed\n\n", ""), /missing section "## Next round"/);
  only(ledger().replace("## Lenses used", "## Dimensions touched\n- defaults\n\n## Lenses used"), /section "## Dimensions touched" appears twice/);
});

test("a ledger past its budget is told to archive, then to fold ranges", () => {
  const rows = Array.from({ length: 45 }, (_, index) => row(index + 1, { angle: "a".repeat(80), evidence: "e".repeat(80), files: "f".repeat(118) }));
  const text = ledger({ rows });
  assert.ok(Buffer.byteLength(text) > BUDGET_BYTES);
  only(text, new RegExp(`ledger is \\d+ bytes, budget ${BUDGET_BYTES} — fold the oldest full rows into Archive lines \\(keep the latest 10\\); still over, fold the oldest Archive lines into a range line`));
});

test("a failed round is recognised by its angle", () => {
  const result = validateLedger(ledger({ rows: [row(1, { angle: "failed, reverted — board flip renders once" })] }), VOCAB);
  assert.equal(result.rows[0].failed, true);
});

test("the lens pool and dimension seeds are read out of the skill text", () => {
  const skill = "# Make It a Bit Better\n\n## Lens pool\n\nfirst-time user (day one) · picky daily user · maintainer in six months · competitor migrant · constrained user (weak network / old device / small screen) · auditor (security, privacy, compliance)\n\n## Dimension seeds\n\nfirst-run & empty states · error messages & failure paths · defaults · speed, felt and real\n· docs & examples · microcopy (labels, buttons) · accessibility · cost (time, tokens, API calls)\n\nFree-form candidates are welcome.\n";
  assert.deepEqual(parseSkillVocab(skill), {
    seeds: ["first-run & empty states", "error messages & failure paths", "defaults", "speed, felt and real", "docs & examples", "microcopy", "accessibility", "cost"],
    lenses: ["first-time user", "picky daily user", "maintainer in six months", "competitor migrant", "constrained user", "auditor"],
  });
  assert.throws(() => parseSkillVocab("# nothing here\n"), /SKILL.md vocabulary unreadable: 0 dimension seeds, 0 lenses/);
});

test("a skill text with CRLF line endings still yields its vocabulary", () => {
  const skill = readFileSync(new URL("../skills/make-it-a-bit-better/SKILL.md", import.meta.url), "utf8");
  const expected = parseSkillVocab(skill);
  const crlf = skill.replace(/\n/g, "\r\n");
  assert.equal(crlf.split("\n").length - crlf.split("\r\n").length, 0);
  assert.deepEqual(parseSkillVocab(crlf), expected);
  assert.equal(expected.seeds.length, 16);
  assert.equal(expected.lenses.length, 8);
});
