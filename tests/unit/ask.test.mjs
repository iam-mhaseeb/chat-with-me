import assert from "node:assert/strict";
import { test } from "node:test";

import { sendQuestion } from "../../src/page/chat/ask.js";

function stubFetch(response) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return response;
  };
  return calls;
}

test("posts the question and email, with a bot-check token when there is one", async () => {
  const calls = stubFetch(Response.json({ ok: true }));
  await sendQuestion({ question: "Rust?", email: "a@b.co", getToken: async () => "tok" });
  assert.equal(calls[0].url, "/api/ask");
  assert.equal(calls[0].init.headers["X-Turnstile-Token"], "tok");
  assert.deepEqual(JSON.parse(calls[0].init.body), { question: "Rust?", email: "a@b.co" });
});

test("sends no token header without a bot check", async () => {
  const calls = stubFetch(Response.json({ ok: true }));
  await sendQuestion({ question: "Rust?", email: "a@b.co" });
  assert.equal("X-Turnstile-Token" in calls[0].init.headers, false);
});

test("throws with the status and error code when the server refuses", async () => {
  stubFetch(Response.json({ error: "rate_limited" }, { status: 429 }));
  await assert.rejects(sendQuestion({ question: "Rust?", email: "a@b.co" }), { status: 429, code: "rate_limited" });
});
