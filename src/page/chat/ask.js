// Client for /api/ask (src/worker/ask.js): sends a question the chat couldn't answer, with the
// visitor's email, so the owner can reply.

// getToken: optional async function returning a Turnstile token for the bot check.
export async function sendQuestion({ question, email, getToken = null }) {
  const token = getToken ? await getToken() : null;
  const res = await fetch("/api/ask", {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { "X-Turnstile-Token": token } : {}) },
    body: JSON.stringify({ question, email }),
  });
  if (!res.ok) {
    const { error } = await res.json().catch(() => ({}));
    throw Object.assign(new Error(`Ask request failed (${res.status})`), { status: res.status, code: error });
  }
}
