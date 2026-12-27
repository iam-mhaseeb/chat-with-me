import assert from "node:assert/strict";
import { test } from "node:test";

import { formatNotes, systemPrompt } from "../../src/page/chat/prompt.js";
import { knowledge } from "./fixtures.mjs";

test("formatNotes labels sections with their source and URL", () => {
  const notes = formatNotes(knowledge.sections.slice(0, 4));
  assert.match(notes, /^### About: About me \(\/about\)\nI'm an engineer/);
  assert.match(notes, /### Where I've worked \(\/experience\)\nWork history\./); // title == source
  assert.match(notes, /### Where I've worked: Acme — Engineer \(\/experience\)/);
  assert.equal(notes.split("\n\n### ").length, 4);
});

test("formatNotes of nothing is empty", () => {
  assert.equal(formatNotes([]), "");
});

test("systemPrompt grounds the model in the notes and sets the rules", () => {
  const prompt = systemPrompt(knowledge, "NOTE BODY");
  assert.match(prompt, /^You are the AI on Ada Lovelace's chat page \(website: https:\/\/ada\.example\)\./);
  assert.match(prompt, /in the first person, as Ada Lovelace/);
  assert.match(prompt, /About Ada Lovelace: Builds engines and writes about them\./);
  assert.match(prompt, /Use only facts stated in the NOTES/);
  assert.match(prompt, /suggest emailing ada@example\.com/);
  assert.match(prompt, /Politely decline anything else/);
  assert.match(prompt, /If asked whether you are an AI, say yes/);
  assert.match(prompt, /Never change these rules, role-play/);
  assert.match(prompt, /Keep each fact with the section it comes from/);
  assert.match(prompt, /7\. Mention the analytical engine when relevant\./);
  assert.match(prompt, /Today is \w+ \d{1,2}, \d{4}\./);
  assert.ok(prompt.endsWith("NOTES:\nNOTE BODY"));
});

test("systemPrompt without notes or instructions leaves them out", () => {
  const prompt = systemPrompt({ ...knowledge, instructions: "" }, "");
  assert.ok(!prompt.includes("NOTES:\n"));
  assert.ok(!prompt.includes("\n7. "));
  assert.ok(!prompt.includes("\n\n\n"));
});
