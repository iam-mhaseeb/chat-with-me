// Client for /api/chat (src/worker/index.js), which answers with Cloudflare Workers AI.

const HISTORY_LIMIT = 6;

export class RemoteAssistant {
  // getToken: optional async function returning a Turnstile token for the bot check.
  constructor({ getToken = null } = {}) {
    this.history = [];
    this.getToken = getToken;
    this.verified = !getToken;
  }

  async post(messages, signal) {
    const send = (token) =>
      fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json", ...(token ? { "X-Turnstile-Token": token } : {}) },
        body: JSON.stringify({ messages }),
        signal,
      });
    // Until the Worker has set its session cookie, send a token with the request.
    let res = await send(this.verified ? null : await this.getToken());
    if (res.status === 403 && this.getToken) {
      const { error } = await res.clone().json().catch(() => ({}));
      if (error === "verification_required" || error === "verification_failed") {
        res = await send(await this.getToken()); // expired session or token: one fresh try
      }
    }
    if (res.ok) this.verified = true;
    return res;
  }

  // Streams the answer, calling onText with the full text so far.
  // `history` is the conversation so far; by default the exchanges this client answered.
  // Throws an error with .status when the server can't answer (rate limit, quota, not deployed).
  async ask(question, onText, signal, history = this.history) {
    const messages = [...history.slice(-HISTORY_LIMIT), { role: "user", content: question }];
    const res = await this.post(messages, signal);
    if (!res.ok || !res.body) {
      throw Object.assign(new Error(`Chat request failed (${res.status})`), { status: res.status });
    }

    let text = "";
    let buffer = "";
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      const events = buffer.split("\n\n");
      buffer = events.pop();
      for (const event of events) {
        for (const line of event.split("\n")) {
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (!data || data === "[DONE]") continue;
          let chunk;
          try {
            chunk = JSON.parse(data);
          } catch {
            continue;
          }
          // Workers AI streams {response}; OpenAI-compatible models stream {choices[0].delta.content}.
          // A chunk that's only a number can arrive as a JSON number, and 0 must still count.
          const delta = String(chunk.response ?? chunk.choices?.[0]?.delta?.content ?? "");
          if (delta) {
            text += delta;
            onText(text);
          }
        }
      }
    }
    if (!text.trim()) throw Object.assign(new Error("Empty answer"), { status: 502 });
    this.history.push({ role: "user", content: question }, { role: "assistant", content: text });
    return text;
  }
}
