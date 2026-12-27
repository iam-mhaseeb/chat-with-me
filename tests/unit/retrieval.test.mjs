import assert from "node:assert/strict";
import { test } from "node:test";

import { Retriever, tokenize } from "../../src/page/chat/retrieval.js";
import { knowledge } from "./fixtures.mjs";

const retriever = new Retriever(knowledge.sections);
const top = async (q) => (await retriever.search(q, 3))[0];

test("tokenize lowercases, drops stopwords and stems", () => {
  assert.deepEqual(tokenize("What are you BUILDING with Django?"), ["build", "django"]);
  assert.deepEqual(tokenize("I built tools"), ["build", "tool"]);
  assert.deepEqual(tokenize("worked processes class"), ["work", "processe", "class"]);
});

test("plurals stem like their singular, -ing words included", () => {
  assert.deepEqual(tokenize("writings writing"), ["writ", "writ"]);
  assert.deepEqual(tokenize("buildings projects"), ["build", "project"]);
});

test("tokenize keeps tech names like c#, node.js and 3d", () => {
  assert.deepEqual(tokenize("C# and Node.js, 3D printing."), ["c#", "node.js", "3d", "print"]);
  assert.deepEqual(tokenize(""), []);
  assert.deepEqual(tokenize("?!"), []);
});

test("search finds sections by keyword", async () => {
  assert.equal((await top("scrapy")).section.id, "work-1");
  assert.equal((await top("lantern")).section.id, "projects-1");
  assert.equal((await top("3d printing")).section.id, "home-1");
});

test("synonyms answer questions phrased differently from the content", async () => {
  assert.equal((await top("How can I get in touch?")).section.id, "contact-0");
  assert.equal((await top("can I hire you")).section.id, "contact-0");
  assert.equal((await top("What's your tech stack?")).section.id, "work-3");
  assert.equal((await top("Tell me about your experience")).section.id, "work-overview");
});

test("one shared word is not a confident match", async () => {
  const hit = await top("favourite pizza experience in rome");
  assert.ok(!hit || hit.score < 0.3, `unexpected confident match: ${hit?.section.title} ${hit?.score}`);
  assert.deepEqual(await retriever.search("zebra quantum"), []);
});

test("scores are sorted, between 0 and 1, and limited", async () => {
  const hits = await retriever.search("python aws django", 3);
  assert.equal(hits.length, 3);
  for (let i = 1; i < hits.length; i++) assert.ok(hits[i - 1].score >= hits[i].score);
  for (const h of hits) assert.ok(h.score > 0 && h.score <= 1.0001);
});

test("loadEmbeddings fails gracefully and is memoised", async () => {
  const r = new Retriever(knowledge.sections);
  const original = console.warn;
  console.warn = () => {};
  try {
    const first = r.loadEmbeddings();
    assert.equal(r.loadEmbeddings(), first);
    assert.equal(await first, false); // Node can't import the CDN URL
  } finally {
    console.warn = original;
  }
  assert.equal((await r.search("scrapy"))[0].section.id, "work-1");
});

test("semantic scores are blended in when embeddings are available", async () => {
  const r = new Retriever(knowledge.sections);
  // Fake 2-d embeddings: only Lantern points the same way as the query.
  r.vectors = knowledge.sections.map((s) => (s.id === "projects-1" ? [1, 0] : [0, 1]));
  r.embedder = async () => ({ tolist: () => [[1, 0]] });
  const [hit] = await r.search("prayer app");
  assert.equal(hit.section.id, "projects-1");
  assert.ok(hit.score >= 0.7);
});

test("a failing embedder falls back to keywords", async () => {
  const r = new Retriever(knowledge.sections);
  r.vectors = knowledge.sections.map(() => [1, 0]);
  r.embedder = async () => {
    throw new Error("boom");
  };
  assert.equal((await r.search("scrapy"))[0].section.id, "work-1");
});

test("an empty knowledge base returns nothing", async () => {
  assert.deepEqual(await new Retriever([]).search("anything"), []);
});

test("coverage measures how much of a question the content mentions anywhere", () => {
  assert.equal(retriever.coverage("Lantern and Scrapy"), 1);
  assert.equal(retriever.coverage("capital of France"), 0);
  assert.equal(retriever.coverage("can I hire you"), 1); // via synonyms
  assert.equal(retriever.coverage("python zebra"), 0.5);
  assert.equal(retriever.coverage("the and of"), 0); // only stopwords
});
