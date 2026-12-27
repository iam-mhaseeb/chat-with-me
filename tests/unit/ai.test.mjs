import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { knowledge } from "./fixtures.mjs";

globalThis.self = globalThis;
const { Assistant, aiAvailability } = await import("../../src/page/chat/ai.js");
const { Retriever } = await import("../../src/page/chat/retrieval.js");

// A stand-in for Chrome's LanguageModel (Prompt API).
function fakeLanguageModel({ availability = "available", quota = 9000, cumulative = false } = {}) {
  const created = [];
  globalThis.LanguageModel = {
    availability: async (options) => {
      assert.deepEqual(options.expectedInputs, [{ type: "text", languages: ["en"] }]);
      return availability;
    },
    create: async (options) => {
      const session = {
        options,
        inputQuota: quota,
        inputUsage: 100,
        prompts: [],
        destroyed: false,
        measureInputUsage: async (text) => Math.ceil(text.length / 4),
        destroy() {
          this.destroyed = true;
        },
        promptStreaming(input) {
          this.prompts.push(input);
          const parts = ["Hello", " from", " Nano"];
          let sofar = "";
          return ReadableStream.from(parts.map((p) => (cumulative ? (sofar += p) : p)));
        },
      };
      created.push(session);
      return session;
    },
  };
  return created;
}

beforeEach(() => {
  delete globalThis.LanguageModel;
});

test("aiAvailability is 'unavailable' without the API or when it throws", async () => {
  assert.equal(await aiAvailability(), "unavailable");
  globalThis.LanguageModel = {
    availability: async () => {
      throw new Error("flag disabled");
    },
  };
  assert.equal(await aiAvailability(), "unavailable");
});

test("aiAvailability passes through Chrome's answer", async () => {
  for (const state of ["available", "downloadable", "downloading", "unavailable"]) {
    fakeLanguageModel({ availability: state });
    assert.equal(await aiAvailability(), state);
  }
});

test("puts all notes in the system prompt when they fit", async () => {
  const created = fakeLanguageModel({ quota: 9000 });
  const assistant = new Assistant(knowledge, new Retriever(knowledge.sections));
  await assistant.start();
  assert.equal(assistant.fullContext, true);
  assert.equal(created.length, 2);
  assert.equal(created[0].destroyed, true); // the measuring session
  const system = created[1].options.initialPrompts[0];
  assert.equal(system.role, "system");
  assert.match(system.content, /NOTES:\n### About: About me/);

  const seen = [];
  const text = await assistant.ask("Who are you?", (t) => seen.push(t));
  assert.equal(text, "Hello from Nano");
  assert.deepEqual(seen, ["Hello", "Hello from", "Hello from Nano"]);
  assert.deepEqual(created[1].prompts, ["Who are you?"]);
});

test("sends only relevant notes with each question when the context is small", async () => {
  const created = fakeLanguageModel({ quota: 1500 });
  const assistant = new Assistant(knowledge, new Retriever(knowledge.sections));
  await assistant.start();
  assert.equal(assistant.fullContext, false);
  assert.equal(created.length, 1);
  assert.ok(!created[0].options.initialPrompts[0].content.includes("NOTES:"));

  await assistant.ask("Tell me about scrapy", () => {});
  const [prompt] = created[0].prompts;
  assert.match(prompt, /^NOTES:\n### Where I've worked: Acme — Engineer/);
  assert.ok(prompt.endsWith("\n\nVisitor: Tell me about scrapy"));
  assert.ok(!prompt.includes("Lantern"));
});

test("handles older Chrome versions that stream cumulative text", async () => {
  fakeLanguageModel({ cumulative: true });
  const assistant = new Assistant(knowledge, new Retriever(knowledge.sections));
  await assistant.start();
  assert.equal(await assistant.ask("hi", () => {}), "Hello from Nano");
});

test("reset starts a fresh session", async () => {
  const created = fakeLanguageModel();
  const assistant = new Assistant(knowledge, new Retriever(knowledge.sections));
  await assistant.start();
  const first = assistant.session;
  await assistant.reset();
  assert.equal(first.destroyed, true);
  assert.notEqual(assistant.session, first);
  assert.equal(created.length, 4);
});
