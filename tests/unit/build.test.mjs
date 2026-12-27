import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { build } from "../../scripts/build.mjs";
import { parseConfig } from "../../scripts/config.mjs";
import { buildKnowledge, parsePage, splitSections } from "../../scripts/knowledge.mjs";
import { initials, inkOn, renderPage } from "../../scripts/page.mjs";

const BASICS = "name: Ada Lovelace\nemail: ada@example.com\n";
const split = (md) => splitSections(md, { source: "Page", url: "", prefix: "p" });

test("splits notes at headings, keeps the parent heading, skips rules and code", () => {
  const sections = split("Intro\n\n## Work\n\n### Acme\n\n*2020 · Remote*\n\nDid [things](https://x.example)\n\n---\n\n```\n# not a heading\n```\n\n## Empty\n");
  assert.deepEqual(sections.map((s) => [s.id, s.title]), [["p-0", "Page"], ["p-1", "Work › Acme"]]);
  assert.equal(sections[1].meta, "2020 · Remote");
  assert.ok(!sections[1].markdown.includes("---"));
  assert.ok(sections[1].markdown.includes("# not a heading"));
  assert.ok(sections[1].text.includes("Did things") && !sections[1].text.includes("]("));
});

test("reads page settings, and names a page after its file without them", () => {
  const page = parsePage("---\ntitle: Work\nurl: https://ada.example/work\n---\n\nHello", "jobs");
  assert.deepEqual([page.title, page.url, page.markdown.trim()], ["Work", "https://ada.example/work", "Hello"]);
  assert.equal(parsePage("Hello", "side-projects").title, "Side projects");
  assert.equal(parsePage("---\r\ntitle: Work\r\n---\r\nHi", "x").title, "Work");
  assert.throws(() => parsePage("---\ntitle: [\n---\nHi", "work"), /content\/work\.md/);
});

test("knowledge has an overview per page and a contact section", () => {
  const config = parseConfig(`${BASICS}tagline: Builds engines.\nlinks:\n  - label: GitHub\n    url: https://github.com/ada\n`);
  const kb = buildKnowledge(config, [
    parsePage("---\ntitle: Work\ndescription: My jobs.\n---\n### Acme — Engineer\n\n*2020*\n\nBuilt.\n\n### Globex — Lead\n\nLed.", "work"),
  ]);
  assert.equal(kb.summary, "Builds engines.");
  assert.deepEqual(kb.sections.map((s) => s.id), ["work-overview", "work-0", "work-1", "contact-0"]);
  assert.equal(kb.sections[0].markdown, "My jobs.\n\n- **Acme — Engineer** · 2020\n- **Globex — Lead**");
  assert.match(kb.sections.at(-1).markdown, /\(mailto:ada@example\.com\)[\s\S]*\(https:\/\/github\.com\/ada\)/);
});

test("config mistakes stop the build with a clear message", () => {
  const cases = [
    ["", /is empty/],
    ["name: Ada", /"email" must be/],
    ["email: ada@example.com", /"name" is required/],
    [`${BASICS}tagine: oops`, /"tagine" isn't a setting/],
    [`${BASICS}accent: blue`, /"accent" must be a hex colour/],
    [`${BASICS}accent: #3b6fd8`, null], // an unquoted # is a YAML comment, so it's just empty
    [`${BASICS}website: javascript:alert(1)`, /"website" must be a full address/],
    [`${BASICS}avatar: //evil.example/x.png`, /"avatar" must start/],
    [`${BASICS}suggestions: What?`, /"suggestions" must be a list/],
    [`${BASICS}links:\n  - label: X`, /needs a label and a url/],
    ["name: [", /isn't valid YAML/],
  ];
  for (const [yaml, error] of cases) {
    if (error) assert.throws(() => parseConfig(yaml), error, yaml);
    else assert.equal(parseConfig(yaml).accent, "");
  }
});

test("the page escapes settings and leaves out what isn't set", () => {
  const html = renderPage(parseConfig(`name: 'Ada <script>"x"'\nemail: ada@example.com\nsuggestions: ['Is "this" <b>ok</b>?']\n`));
  assert.ok(!html.includes("<script>\"x\"") && !html.includes("<b>ok"));
  assert.match(html, /data-question="Is &quot;this&quot; &lt;b&gt;ok&lt;\/b&gt;\?"/);
  for (const name of ["turnstile-sitekey", "newsletter", "booking", "avatar-url"]) assert.ok(!html.includes(`data-${name}`), name);
  assert.equal(initials("Ada King Lovelace"), "AL");
  assert.equal(initials("Ada"), "A");
  assert.equal(inkOn("#ffee00"), "#000000");
  assert.equal(inkOn("#1a237e"), "#ffffff");
});

test("build writes the page, notes and public files, and replaces old output", async () => {
  const site = await mkdtemp(join(tmpdir(), "chat-with-me-"));
  const out = join(site, "out");
  await mkdir(join(site, "content"));
  await mkdir(join(site, "public"));
  await mkdir(out);
  await writeFile(join(out, "stale.html"), "old");
  await writeFile(join(site, "config.yaml"), BASICS);
  await writeFile(join(site, "public/me.jpg"), "jpg");
  await assert.rejects(build({ site, out }), /no notes yet/);
  assert.equal(await readFile(join(out, "stale.html"), "utf8"), "old"); // a failed build changes nothing

  await writeFile(join(site, "content/about.md"), "I build engines.");
  await build({ site, out });
  for (const file of ["index.html", "style.css", "me.jpg", "chat/chat.js", "vendor/marked.js", "vendor/purify.js"]) {
    assert.ok((await readFile(join(out, file))).length, file);
  }
  assert.equal(JSON.parse(await readFile(join(out, "chat/knowledge.json"), "utf8")).author, "Ada Lovelace");
  await assert.rejects(readFile(join(out, "stale.html")));
});
