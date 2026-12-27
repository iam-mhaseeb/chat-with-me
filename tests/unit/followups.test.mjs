import assert from "node:assert/strict";
import { test } from "node:test";

import { followUps, questionFor } from "../../src/page/chat/followups.js";
import { Retriever } from "../../src/page/chat/retrieval.js";
import { knowledge } from "./fixtures.mjs";

const retriever = new Retriever(knowledge.sections);
const byId = Object.fromEntries(knowledge.sections.map((s) => [s.id, s]));
const starters = ["What are you building right now?", "How can I get in touch?", "What's your tech stack?"];

test("questionFor phrases projects, jobs and contact; other sections get none", () => {
  assert.equal(questionFor(byId["projects-1"]), "Tell me about Lantern");
  assert.equal(questionFor(byId["work-1"]), "What did you do as Engineer at Acme?");
  assert.equal(questionFor(byId["contact-0"]), "How can I get in touch?");
  assert.equal(questionFor(byId["home-0"]), null);
  assert.equal(questionFor(byId["work-3"]), null);
});

test("suggests projects and jobs the answer mentions, then related ones, then starters", async () => {
  const qs = await followUps(retriever, {
    question: "What are you building right now?",
    answer: "Mostly Lantern. Before that I was an Engineer at Acme.",
    asked: ["What are you building right now?"],
    fallback: starters,
  });
  assert.deepEqual(qs.slice(0, 2), ["Tell me about Lantern", "What did you do as Engineer at Acme?"]);
  assert.equal(qs.length, 3);
  assert.ok(!qs.includes("What are you building right now?"));
});

test("related to the question when the answer mentions nothing", async () => {
  const qs = await followUps(retriever, { question: "What did you build with Scrapy?", answer: "A pipeline.", fallback: starters });
  assert.equal(qs[0], "What did you do as Engineer at Acme?");
});

test("never repeats asked questions or the subject just asked about", async () => {
  const qs = await followUps(retriever, {
    question: "Tell me about Lantern",
    answer: "Lantern is about reading lists.",
    asked: ["Tell me about Lantern", "How can I get in touch?"],
    fallback: starters,
  });
  assert.ok(!qs.includes("Tell me about Lantern"));
  assert.ok(!qs.includes("How can I get in touch?"));
  assert.equal(new Set(qs).size, qs.length);
});

test("falls back to starters when nothing related exists, and respects the limit", async () => {
  const qs = await followUps(retriever, { question: "zebra", answer: "", asked: [], fallback: starters, limit: 2 });
  assert.deepEqual(qs, starters.slice(0, 2));
});

test("tops up from all projects and jobs once the starters are used", async () => {
  const qs = await followUps(retriever, { question: "zebra", answer: "", asked: starters, fallback: starters });
  // The fixture has only these two left (contact is a starter).
  assert.deepEqual(qs, ["What did you do as Engineer at Acme?", "Tell me about Lantern"]);
});

test("skips sections a search-mode answer showed in full", async () => {
  const qs = await followUps(retriever, {
    question: "What did you build with Scrapy?",
    answer: "**Acme — Engineer**\n\nBuilt a Scrapy pipeline.",
    fallback: starters,
  });
  assert.ok(!qs.includes("What did you do as Engineer at Acme?"));
});

test("sources are the pages behind an answer, without duplicates or sections that have no page", async () => {
  const { sourcesFor } = await import("../../src/page/chat/followups.js");
  let pages = await sourcesFor(retriever, {
    question: "What are you building right now?",
    answer: "Mostly Lantern. Before that I was an Engineer at Acme.",
  });
  assert.deepEqual(pages.slice(0, 2), [
    { url: "/projects", label: "Projects" },
    { url: "/experience", label: "Where I've worked" },
  ]);
  assert.ok(pages.some((p) => p.url === "/about"));
  assert.equal(new Set(pages.map((p) => p.url)).size, pages.length);

  pages = await sourcesFor(retriever, { question: "How can I get in touch?", answer: "Email me." });
  assert.ok(!pages.some((p) => !p.url));

  pages = await sourcesFor(retriever, { question: "x", answer: "**Acme — Engineer**\n\nBuilt a pipeline." });
  assert.deepEqual(pages, [{ url: "/experience", label: "Where I've worked" }]);
});

test("after showing a job in full, suggests others from the same page", async () => {
  const extra = {
    id: "work-9",
    title: "Globex — Lead",
    source: "Where I've worked",
    url: "/experience",
    markdown: "*2023*\n\nLed things.",
    text: "2023 Led things.",
    meta: "2023",
  };
  const r = new Retriever([...knowledge.sections, extra]);
  const qs = await followUps(r, {
    question: "What did you do at Acme?",
    answer: "**Acme — Engineer**\n\nBuilt a Scrapy pipeline.",
    fallback: starters,
  });
  assert.equal(qs[0], "What did you do as Lead at Globex?");
});
