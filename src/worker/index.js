// Cloudflare Worker: serves the chat page from dist/ and answers /api/chat with Workers AI.
// scripts/build.mjs makes dist/ (wrangler runs it automatically).

import { questionFor } from "../page/chat/followups.js";
import { guard } from "../page/chat/guard.js";
import { formatNotes, systemPrompt } from "../page/chat/prompt.js";
import { Retriever } from "../page/chat/retrieval.js";
import { ask, cleanUp } from "./ask.js";
import { hasSession, sessionCookie, verifyToken } from "./turnstile.js";

// To use another model, change this to a text generation model from
// https://developers.cloudflare.com/workers-ai/models/. Most of an answer's cost is the notes sent
// with it, so only the sections relevant to the question go along.
// Prices: https://developers.cloudflare.com/workers-ai/platform/pricing/
const MODEL = "@cf/qwen/qwen3.8-27b";
const MAX_MESSAGES = 7;
const MAX_MESSAGE_CHARS = 1000;
const MAX_ANSWER_TOKENS = 400;
const TEMPERATURE = 0.2; // low, so answers stick to the notes
const NOTE_SECTIONS = 5; // sections sent with each question, at most...
const MIN_NOTE_SCORE = 0.1; // ...each scoring at least this share of the best one
const ANSWER_TTL = 7 * 24 * 60 * 60; // seconds a cached answer to a suggested question lasts

let knowledge = null;
let retriever = null;
let version = ""; // changes whenever the content does, so cached answers never go stale
let suggested = new Set(); // questions the page itself offers; their answers are cached

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/api/chat") return chat(request, env, url, ctx);
    if (url.pathname === "/api/ask") {
      const kb = await loadKnowledge(env, url).catch(() => null);
      return kb?.email ? ask(request, env, url, kb.email) : json({ error: "unavailable" }, 503);
    }
    return env.ASSETS.fetch(request);
  },
};

function json(body, status) {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

async function loadKnowledge(env, url) {
  if (!knowledge) {
    const res = await env.ASSETS.fetch(new URL("/chat/knowledge.json", url));
    if (!res.ok) throw new Error(`knowledge.json: ${res.status}`);
    const text = await res.text();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    const kb = JSON.parse(text);
    version = [...new Uint8Array(digest).slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
    suggested = new Set(
      [...(kb.suggestions || []), ...kb.sections.map(questionFor)].filter(Boolean).map(normalize),
    );
    retriever = new Retriever(kb.sections);
    knowledge = kb;
  }
  return knowledge;
}

const normalize = (question) => question.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

// The sections relevant to the question, plus the best ones for the last couple of questions so
// follow-ups ("and before that?") keep their context. Questions search can't place (like "who
// are you?" or other languages) get all the notes.
async function notesFor(question, history) {
  const best = async (text, limit) => {
    const hits = await retriever.search(text, limit);
    return hits.filter((h) => h.score >= hits[0].score * MIN_NOTE_SCORE).map((h) => h.section);
  };
  const picked = new Set(await best(question, NOTE_SECTIONS));
  if (!picked.size) return knowledge.sections;
  for (const message of history.filter((m) => m.role === "user").slice(-2)) {
    for (const section of await best(message.content, 2)) picked.add(section);
  }
  return knowledge.sections.filter((s) => picked.has(s)); // in their own order
}

// Reads a Workers AI event stream to the end and returns the answer text, or "" if it was cut off.
async function streamedText(stream) {
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  let text = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return "";
    buffer += value;
    const events = buffer.split("\n\n");
    buffer = events.pop();
    for (const event of events) {
      const data = event.replace(/^data: ?/, "").trim();
      if (data === "[DONE]") return text;
      try {
        const chunk = JSON.parse(data);
        text += chunk.response ?? chunk.choices?.[0]?.delta?.content ?? "";
      } catch {
        // not an answer event
      }
    }
  }
}

async function saveAnswer(env, key, stream) {
  const text = await streamedText(stream);
  if (text.trim()) await env.ANSWERS.put(key, text, { expirationTtl: ANSWER_TTL });
}

// A fixed reply in the same server-sent-events shape Workers AI streams.
function eventStream(text, extraHeaders = {}) {
  const body = `data: ${JSON.stringify({ response: text })}\n\ndata: [DONE]\n\n`;
  return new Response(body, {
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", ...extraHeaders },
  });
}

function cleanMessages(raw) {
  if (!Array.isArray(raw)) return null;
  const messages = raw
    .slice(-MAX_MESSAGES)
    .filter((m) => (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string")
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_MESSAGE_CHARS) }));
  return messages.at(-1)?.role === "user" && messages.at(-1).content.trim() ? messages : null;
}

async function chat(request, env, url, ctx) {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  // Only this site's own pages may spend the AI allowance.
  const origin = request.headers.get("Origin");
  if (origin && URL.parse(origin)?.host !== url.host) return json({ error: "forbidden" }, 403);

  if (env.CHAT_LIMITER) {
    const key = request.headers.get("CF-Connecting-IP") || "unknown";
    const { success } = await env.CHAT_LIMITER.limit({ key });
    if (!success) return json({ error: "rate_limited" }, 429);
  }

  if (env.DB && ctx) ctx.waitUntil(cleanUp(env.DB));

  let messages;
  try {
    messages = cleanMessages((await request.json()).messages);
  } catch {
    messages = null;
  }
  if (!messages) return json({ error: "bad_request" }, 400);

  try {
    const kb = await loadKnowledge(env, url);
    // The page runs the same checks, but the API can be called directly.
    const verdict = await guard(messages.at(-1).content, { knowledge: kb, retriever, history: messages.slice(0, -1) });
    if (verdict.reply) return eventStream(verdict.reply);

    // The page's own suggested questions stand alone, so they're answered without the
    // conversation and the answer is cached: most visitors click the same few.
    const question = messages.at(-1).content;
    const key = env.ANSWERS && suggested.has(normalize(question)) ? `answer:${version}:${MODEL}:${normalize(question)}` : null;
    if (key) {
      const cached = await env.ANSWERS.get(key).catch(() => null);
      if (cached) return eventStream(cached, { "x-answer-cache": "hit" });
      messages = messages.slice(-1);
    }

    // Bot check before spending Neurons (only once a Turnstile secret is configured).
    const headers = { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" };
    const secret = env.TURNSTILE_SECRET_KEY;
    if (secret && !(await hasSession(request, secret))) {
      const token = request.headers.get("X-Turnstile-Token");
      if (!token) return json({ error: "verification_required" }, 403);
      const ip = request.headers.get("CF-Connecting-IP") || undefined;
      if (!(await verifyToken(secret, token, { ip, hostname: url.hostname }))) {
        return json({ error: "verification_failed" }, 403);
      }
      headers["set-cookie"] = await sessionCookie(secret);
    }

    const notes = formatNotes(await notesFor(question, messages.slice(0, -1)));
    const stream = await env.AI.run(MODEL, {
      chat_template_kwargs: { enable_thinking: false }, // answer straight away: thinking tripled the cost
      messages: [{ role: "system", content: systemPrompt(kb, notes) }, ...messages],
      stream: true,
      max_tokens: MAX_ANSWER_TOKENS,
      temperature: TEMPERATURE,
    });
    if (!key) return new Response(stream, { headers });
    const [answer, copy] = stream.tee();
    const saving = saveAnswer(env, key, copy).catch((err) => console.error("Caching the answer failed:", err?.message || err));
    if (ctx) ctx.waitUntil(saving);
    return new Response(answer, { headers });
  } catch (err) {
    // Most often the free daily allowance is used up; the page falls back to search mode.
    console.error("Workers AI failed:", err?.message || err);
    return json({ error: "unavailable" }, 503);
  }
}
