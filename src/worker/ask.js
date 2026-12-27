// /api/ask: a visitor the chat couldn't answer leaves their email and question. The Worker
// emails it to the owner through Resend (reply goes straight to the visitor) and keeps a
// copy in D1. Resend's free plan covers this; set the RESEND_API_KEY secret to turn email on.

import { verifyToken } from "./turnstile.js";

const MAX_QUESTION_CHARS = 1000;
const MIN_QUESTION_CHARS = 3;
const MAX_EMAIL_CHARS = 254;
const KEEP_DAYS = 90; // saved questions are deleted after this long
const EMAIL_PATTERN = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;

function json(body, status) {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

async function save(db, question, email) {
  await db.exec("CREATE TABLE IF NOT EXISTS questions (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL, email TEXT NOT NULL, question TEXT NOT NULL)");
  const now = Date.now();
  await db.prepare("DELETE FROM questions WHERE created_at < ?").bind(now - KEEP_DAYS * 24 * 60 * 60 * 1000).run();
  await db.prepare("INSERT INTO questions (created_at, email, question) VALUES (?, ?, ?)").bind(now, email, question).run();
}

async function notify(apiKey, { to, from, email, question }) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({
      from: `Chat <${from}>`,
      to: [to],
      reply_to: email,
      subject: "A visitor has a question for you",
      text: `${email} asked your chat something it couldn't answer:\n\n${question}\n\nReply to this email to answer them.`,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Resend: ${res.status} ${(await res.text()).slice(0, 200)}`);
}

// Deletes saved questions older than KEEP_DAYS. Runs with chat messages, at most once a day.
let cleaned = 0;
export async function cleanUp(db, now = Date.now()) {
  if (now - cleaned < 24 * 60 * 60 * 1000) return;
  cleaned = now;
  try {
    await db.prepare("DELETE FROM questions WHERE created_at < ?").bind(now - KEEP_DAYS * 24 * 60 * 60 * 1000).run();
  } catch {
    // no table yet: nobody has left a question
  }
}

// `owner` is the address that receives questions. Resend lets onboarding@resend.dev send only to
// the address your Resend account uses; to send from your own domain, verify it in Resend and set
// ASK_FROM.
export async function ask(request, env, url, owner) {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const origin = request.headers.get("Origin");
  if (origin && URL.parse(origin)?.host !== url.host) return json({ error: "forbidden" }, 403);

  if (env.ASK_LIMITER) {
    const key = request.headers.get("CF-Connecting-IP") || "unknown";
    const { success } = await env.ASK_LIMITER.limit({ key });
    if (!success) return json({ error: "rate_limited" }, 429);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "bad_request" }, 400);
  }
  const question = typeof body?.question === "string" ? body.question.trim() : "";
  const email = typeof body?.email === "string" ? body.email.trim() : "";
  if (question.length < MIN_QUESTION_CHARS || question.length > MAX_QUESTION_CHARS) return json({ error: "bad_question" }, 400);
  if (email.length > MAX_EMAIL_CHARS || !EMAIL_PATTERN.test(email)) return json({ error: "bad_email" }, 400);

  // Every submission needs a fresh bot check: it sends mail and writes to the database.
  const secret = env.TURNSTILE_SECRET_KEY;
  if (secret) {
    const token = request.headers.get("X-Turnstile-Token");
    if (!token) return json({ error: "verification_required" }, 403);
    const ip = request.headers.get("CF-Connecting-IP") || undefined;
    if (!(await verifyToken(secret, token, { ip, hostname: url.hostname }))) return json({ error: "verification_failed" }, 403);
  }

  const from = env.ASK_FROM || "onboarding@resend.dev";
  const jobs = [];
  if (env.DB) jobs.push(save(env.DB, question, email));
  if (env.RESEND_API_KEY) jobs.push(notify(env.RESEND_API_KEY, { to: owner, from, email, question }));
  const results = await Promise.allSettled(jobs);
  for (const result of results) if (result.status === "rejected") console.error("Passing on a question failed:", result.reason?.message || result.reason);
  // Either one is enough: the question reached the owner or is saved to be read later.
  if (!results.some((r) => r.status === "fulfilled")) return json({ error: "unavailable" }, 503);
  return json({ ok: true }, 200);
}
