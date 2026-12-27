import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { RemoteAssistant } from "../../src/page/chat/remote.js";
import { sseStream } from "./fixtures.mjs";

const realFetch = globalThis.fetch;
let requests = [];

function serve(...responses) {
  requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url, init, body: JSON.parse(init.body) });
    const next = responses.shift();
    return typeof next === "function" ? next() : next;
  };
}

const sse = (events, opts) =>
  new Response(sseStream(events, opts), { headers: { "content-type": "text/event-stream" } });

afterEach(() => {
  globalThis.fetch = realFetch;
});

test("streams Workers AI {response} chunks and reports text so far", async () => {
  serve(sse([{ response: "Hi" }, { response: " there" }, { response: "!" }, "[DONE]"]));
  const seen = [];
  const text = await new RemoteAssistant().ask("Hello?", (t) => seen.push(t));
  assert.equal(text, "Hi there!");
  assert.deepEqual(seen, ["Hi", "Hi there", "Hi there!"]);
  assert.equal(requests[0].url, "/api/chat");
  assert.equal(requests[0].init.method, "POST");
  assert.deepEqual(requests[0].body, { messages: [{ role: "user", content: "Hello?" }] });
});

test("keeps digits that arrive as JSON numbers, zeros included", async () => {
  serve(sse([{ response: "From " }, { response: 2 }, { response: 0 }, { response: 21 }, { response: ", by " }, { choices: [{ delta: { content: 1 } }] }, { choices: [{ delta: { content: 0 } }] }, { response: "%" }, "[DONE]"]));
  const text = await new RemoteAssistant().ask("When?", () => {});
  assert.equal(text, "From 2021, by 10%");
});

test("understands OpenAI-style delta chunks and ignores usage-only events", async () => {
  serve(
    sse([
      { choices: [{ delta: { content: "One" } }] },
      { choices: [{ delta: {} }] },
      { usage: { total_tokens: 3 } },
      { choices: [{ delta: { content: " two" } }] },
      "[DONE]",
    ]),
  );
  assert.equal(await new RemoteAssistant().ask("q", () => {}), "One two");
});

test("handles events split across network chunks and junk lines", async () => {
  const words = "The quick brown fox jumps over the lazy dog".split(" ").map((w) => ({ response: `${w} ` }));
  serve(sse(["not json", ...words, "[DONE]"], { splitEvery: 7 }));
  assert.equal(await new RemoteAssistant().ask("q", () => {}), "The quick brown fox jumps over the lazy dog ");
});

test("keeps conversation history, capped to the last 6 messages", async () => {
  const assistant = new RemoteAssistant();
  for (let i = 1; i <= 5; i++) {
    serve(sse([{ response: `answer ${i}` }, "[DONE]"]));
    await assistant.ask(`question ${i}`, () => {});
  }
  const sent = requests[0].body.messages;
  assert.equal(sent.length, 7);
  assert.deepEqual(sent[0], { role: "user", content: "question 2" });
  assert.deepEqual(sent.at(-2), { role: "assistant", content: "answer 4" });
  assert.deepEqual(sent.at(-1), { role: "user", content: "question 5" });
  assert.equal(assistant.history.length, 10);
});

test("errors carry the HTTP status and don't add to history", async () => {
  const assistant = new RemoteAssistant();
  for (const status of [404, 429, 503]) {
    serve(Response.json({ error: "x" }, { status }));
    await assert.rejects(assistant.ask("q", () => {}), (err) => err.status === status);
  }
  assert.deepEqual(assistant.history, []);
});

test("an empty answer is an error", async () => {
  serve(sse([{ response: "  " }, "[DONE]"]));
  await assert.rejects(new RemoteAssistant().ask("q", () => {}), (err) => err.status === 502);
});

test("passes the abort signal to fetch", async () => {
  const controller = new AbortController();
  serve(sse([{ response: "ok" }, "[DONE]"]));
  await new RemoteAssistant().ask("q", () => {}, controller.signal);
  assert.equal(requests[0].init.signal, controller.signal);
});

test("sends a bot-check token until verified, and retries once with a fresh one", async () => {
  let tokens = 0;
  const assistant = new RemoteAssistant({ getToken: async () => `token-${++tokens}` });
  serve(sse([{ response: "one" }, "[DONE]"]));
  await assistant.ask("q1", () => {});
  assert.equal(requests[0].init.headers["X-Turnstile-Token"], "token-1");

  // Verified: no token on the next request.
  serve(sse([{ response: "two" }, "[DONE]"]));
  await assistant.ask("q2", () => {});
  assert.equal(requests[0].init.headers["X-Turnstile-Token"], undefined);

  // Session expired: the server asks again, and the client retries with a new token.
  serve(Response.json({ error: "verification_required" }, { status: 403 }), sse([{ response: "three" }, "[DONE]"]));
  assert.equal(await assistant.ask("q3", () => {}), "three");
  assert.equal(requests.length, 2);
  assert.equal(requests[1].init.headers["X-Turnstile-Token"], "token-2");

  // A second failure is final.
  serve(
    Response.json({ error: "verification_failed" }, { status: 403 }),
    Response.json({ error: "verification_failed" }, { status: 403 }),
  );
  await assert.rejects(assistant.ask("q4", () => {}), (err) => err.status === 403);
});

test("can send a conversation history kept by the caller", async () => {
  serve(sse([{ response: "ok" }, "[DONE]"]));
  const history = [
    { role: "user", content: "earlier" },
    { role: "assistant", content: "a search answer" },
  ];
  await new RemoteAssistant().ask("And before that?", () => {}, undefined, history);
  assert.deepEqual(requests[0].body.messages, [...history, { role: "user", content: "And before that?" }]);
});
