import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { BUDGET_BYTES, CAPS, parseSkillVocab, validateLedger } from "../scripts/ledger-format.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SKILL_CAPS = { characters: 16000, headroom: 400, line: 400, readmeRoundWords: 260, readmeItemWords: 55, readmeItemChars: 120 };
const ROUND_REPORT = ["angle:", "who feels it:", "what changed:", "evidence:", "icebox additions:", "next-round hint:"];
const RUN_SUMMARY = ["rounds:", "changes:", "icebox added:", "leftovers:"];

const read = (relative) => readFileSync(path.join(ROOT, relative), "utf8");
const json = (relative) => JSON.parse(read(relative));

const pkg = json("package.json");
const zcode = json(".zcode-plugin/plugin.json");
const codex = json(".codex-plugin/plugin.json");
const skillDirs = readdirSync(path.join(ROOT, "skills")).filter((name) => existsSync(path.join(ROOT, "skills", name, "SKILL.md")));
const skill = read(`skills/${skillDirs[0]}/SKILL.md`);
const helper = read("scripts/ledger.mjs");
const readme = { en: read("README.md"), cn: read("README_CN.md") };
const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(skill)?.[1] ?? "";
const description = /^description: (.+)$/m.exec(frontmatter)?.[1] ?? "";

function sections(text) {
  const found = [];
  let current = null;
  for (const line of text.split("\n")) {
    const match = /^## (.+)$/.exec(line);
    if (match) {
      current = { heading: match[1], lines: [] };
      found.push(current);
    } else if (current) {
      current.lines.push(line);
    }
  }
  return found;
}

const shape = (section) => ({
  bullets: section.lines.filter((line) => line.startsWith("- ")).length,
  numbered: section.lines.filter((line) => /^\d+\. /.test(line)).length,
  tableRows: section.lines.filter((line) => line.startsWith("|")).length,
});

const words = (text) => text.trim().split(/\s+/).length;

function inOrder(text, labels) {
  let cursor = -1;
  for (const label of labels) {
    const at = text.indexOf(label, cursor + 1);
    assert.ok(at > cursor, `"${label}" is missing or out of order`);
    cursor = at;
  }
}

test("one version everywhere", () => {
  const changelog = /^## (\S+)/m.exec(read("CHANGELOG.md"))?.[1];
  assert.equal(skillDirs.length, 1);
  assert.deepEqual(
    { package: pkg.version, zcode: zcode.version, codex: codex.version, changelog },
    { package: pkg.version, zcode: pkg.version, codex: pkg.version, changelog: pkg.version },
  );
  for (const text of Object.values(readme)) {
    assert.match(text, new RegExp(`\\*\\*${pkg.version.replace(/\\./g, "\\.")}\\*\\* —`));
  }
});

test("names and descriptions agree across the manifests and the skill", () => {
  const name = skillDirs[0];
  assert.equal(pkg.name, name);
  assert.equal(zcode.name, name);
  assert.equal(codex.name, name);
  assert.equal(/^name: (.+)$/m.exec(frontmatter)?.[1], name);
  assert.equal(pkg.description, zcode.description);
  assert.equal(codex.description, zcode.description);
  assert.equal(zcode.description_i18n.en, zcode.description);
  assert.equal(codex.skills, zcode.skills === "skills" ? "./skills/" : zcode.skills);
  assert.ok(existsSync(path.join(ROOT, codex.skills)));
});

test("the DSH bound and the Node floor are stated the same way in both READMEs", () => {
  for (const text of Object.values(readme)) {
    assert.ok(text.includes(pkg.engines.dsh), `README does not state the bound ${pkg.engines.dsh}`);
    assert.match(text, /Node 18\.13 or newer|Node 18\.13 或更新/);
  }
  assert.match(pkg.engines.node, /^>=18\.13/);
});

test("the team-repo decision comes before the first commit the protocol can make", () => {
  inOrder(skill, ["- **Repo gate (git mode):**", "- **Team repo**", "Read the product:", "- **Ledger privacy (git mode):**"]);
  assert.ok(skill.includes("commit that line alone at once as `mabb: ignore the ledger` (team repo: only once its branch is confirmed);"));
});

test("the round report and run summary keep their fixed shape", () => {
  inOrder(skill, ROUND_REPORT);
  inOrder(skill, RUN_SUMMARY);
  for (const text of Object.values(readme)) {
    for (const label of [...ROUND_REPORT, ...RUN_SUMMARY]) assert.ok(text.includes(label), `README lacks the field ${label}`);
  }
});

test("the caps the README states are the caps the skill and the checker enforce", () => {
  assert.match(skill, /≤3 files or ≈100 lines/);
  assert.ok(readme.en.includes("≤3 files / ≈100 lines"));
  assert.ok(readme.cn.includes("≤3 文件 / ≈100 行"));
  for (const text of Object.values(readme)) {
    assert.ok(text.includes(`${SKILL_CAPS.characters.toLocaleString("en-US")}`));
    assert.match(text, /body lines of 400 or fewer|正文每行不超过 400 字符/);
    assert.ok(text.includes("`.agents/mabb/`"));
  }
  assert.ok(skill.includes(`${SKILL_CAPS.characters.toLocaleString("en-US")} characters and ${SKILL_CAPS.line} per line`));
  assert.match(skill, new RegExp(`(?:at most|top) ${CAPS.backlogEntries}`));
  assert.ok(skill.includes(`at ${CAPS.iceboxEntries} entries`));
  assert.ok(skill.includes(`latest ${CAPS.fullRowsKept} full rows`));
  assert.ok(skill.includes(`${BUDGET_BYTES.toLocaleString("en-US")} bytes`));
  assert.equal(CAPS.evidence, CAPS.angle, "the skill states one cap for angle and evidence");
  assert.ok(skill.includes(`angle and evidence ≤ ${CAPS.angle} characters, files ≤ ${CAPS.files}`));
  assert.ok(skill.includes(`backlog ideas ≤ ${CAPS.backlogText}, icebox ideas ≤ ${CAPS.iceboxText}`));
  assert.ok(skill.includes(`the next-round line ≤ ${CAPS.nextRound}`));
  assert.ok(skill.includes(`archive lines ≤ ${CAPS.archiveLine} (a range's note ≤ ${CAPS.archiveNote})`));
  assert.ok(skill.includes(`at most ${CAPS.maxLenses}`));
});

test("the skill spells out the checker's rules for overflow counts, failed copies and reverts", () => {
  assert.ok(skill.includes("more than four files: list three, or fewer to fit, then `+N`, no comma before it: `a, b, c +2`"));
  assert.ok(skill.includes("`.agents/mabb/failed/N/` (`N-2` … on a repeat failure)"));
  assert.ok(skill.includes('git revert --no-commit <round hash> && git commit -m "mabb #N: revert"'));
  assert.ok(skill.includes('a plain `git revert`\'s `Revert "…"` subject'));
});

test("the skill text stays inside its size caps", () => {
  assert.ok(skill.length <= SKILL_CAPS.characters, `SKILL.md is ${skill.length} characters, cap ${SKILL_CAPS.characters}`);
  assert.ok(
    skill.length <= SKILL_CAPS.characters - SKILL_CAPS.headroom,
    `SKILL.md is ${skill.length} characters — keep ${SKILL_CAPS.headroom} characters free under the ${SKILL_CAPS.characters} cap (at most ${SKILL_CAPS.characters - SKILL_CAPS.headroom})`,
  );
  const body = skill.replace(/^---\n[\s\S]*?\n---\n/, "").split("\n");
  const long = body.map((line, index) => ({ line, index: index + frontmatter.split("\n").length + 3 })).filter((item) => item.line.length > SKILL_CAPS.line);
  assert.deepEqual(long.map((item) => `line ${item.index}: ${item.line.length} characters`), []);
  for (const name of Object.values(CAPS)) assert.ok(Number.isInteger(name) && name > 0);
});

test("the ledger template in the skill is a valid ledger", () => {
  const template = /```markdown\n([\s\S]*?)```/.exec(skill)?.[1];
  assert.ok(template, "SKILL.md carries no ledger template");
  const result = validateLedger(template, parseSkillVocab(skill));
  assert.deepEqual(result.findings, []);
  assert.equal(result.legacy, false);
  assert.equal(result.nextRound, 2);
});

test("the lens pool and the dimension seeds are readable from the skill", () => {
  const vocab = parseSkillVocab(skill);
  assert.equal(vocab.seeds.length, 16);
  assert.equal(vocab.lenses.length, 8);
  assert.equal(new Set(vocab.seeds).size, 16);
  assert.equal(new Set(vocab.lenses).size, 8);
  for (const name of [...vocab.seeds, ...vocab.lenses]) {
    assert.ok(!/[,()]/.test(name), `"${name}" contains a comma or parenthesis, which would break the comma-separated ledger lists`);
  }
});

test("every helper command the skill names exists, and every command is named", () => {
  const commands = [...helper.matchAll(/^  node scripts\/ledger\.mjs (\w+)/gm)].map((match) => match[1]);
  assert.deepEqual([...new Set(commands)].sort(), ["backup", "check", "fail"]);
  for (const command of commands) assert.ok(skill.includes(`ledger.mjs ${command}`), `the skill never calls ${command}`);
  assert.ok(skill.includes("--no-git"));
  for (const flag of ["--target", "--round"]) assert.ok(skill.includes(flag));
});

test("the What's new window holds two entries and its tail matches the changelog", () => {
  const headings = [...read("CHANGELOG.md").matchAll(/^## (\S+)/gm)].map((match) => match[1]);
  for (const text of Object.values(readme)) {
    const section = sections(text).find((item) => /What's new|版本历史/.test(item.heading));
    assert.ok(section, "no What's new section");
    const versions = [...section.lines.join("\n").matchAll(/^\*\*(\S+)\*\* —/gm)].map((match) => match[1]);
    assert.deepEqual(versions, [pkg.version, headings[1]]);
  }
});

test("the skill description names the plugin's own short name", () => {
  assert.match(description, /"mabb"/);
  assert.ok(description.length <= 1024);
});

test("README_CN mirrors README section for section", () => {
  const en = sections(readme.en);
  const cn = sections(readme.cn);
  assert.equal(en.length, cn.length);
  en.forEach((section, index) => assert.deepEqual(shape(section), shape(cn[index]), `section ${index + 1} (${section.heading})`));
});

test("the README stays a summary of the protocol, not a second copy", () => {
  for (const [language, text] of Object.entries(readme)) {
    const round = sections(text).find((section) => /round looks like|一轮长什么样/.test(section.heading));
    assert.ok(round, "no round section");
    const items = round.lines.filter((line) => /^\d+\. /.test(line));
    assert.equal(items.length, 7);
    const total = items.reduce((sum, item) => sum + words(item), 0);
    assert.ok(total <= SKILL_CAPS.readmeRoundWords, `${language} round section is ${total} words`);
    for (const item of items) {
      if (language === "en") assert.ok(words(item) <= SKILL_CAPS.readmeItemWords, `item too long (${words(item)} words): ${item}`);
      else assert.ok(item.length <= SKILL_CAPS.readmeItemChars, `条目过长（${item.length} 字）：${item}`);
    }
    assert.match(round.lines.join("\n"), /\]\(skills\/[^)]+SKILL\.md\)/);
  }
});

test("the repository pins LF line endings, so no autocrlf setting delivers a CRLF skill", () => {
  assert.match(read(".gitattributes"), /^\* text=auto eol=lf$/m);
});

test("the package ships the helper and lists only files that exist", () => {
  assert.ok(pkg.files.includes("scripts/"));
  assert.ok(pkg.files.includes("skills/"));
  for (const entry of pkg.files) assert.ok(existsSync(path.join(ROOT, entry)), `package.json lists ${entry}, which does not exist`);
  assert.match(pkg.scripts.test, /^node --test /);
});
