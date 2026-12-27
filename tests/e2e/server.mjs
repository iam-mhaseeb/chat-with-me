// Builds tests/e2e/site and runs src/worker/index.js over it on Node, with a scriptable stand-in for
// Workers AI and the rate limiter. Test-only: the real chat runs on Cloudflare.
//   POST /__test/mode {"mode": "ok" | "quota" | "limited", "delay": ms, "turnstile": bool}
//   With turnstile on, the Worker requires a bot check; the token "human" passes.
//   GET  /__test/state -> {"calls": n, "lastMessages": [...]}

import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "../../scripts/build.mjs";
import worker from "../../src/worker/index.js";

const PORT = Number(process.env.PORT || 8791);
const DIST = fileURLToPath(new URL(`./.dist/${PORT}/`, import.meta.url));
await build({ site: fileURLToPath(new URL("./site/", import.meta.url)), out: DIST });
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
};

let mode = "ok";
let delay = 15;
let calls = 0;
let verifications = 0;
const questions = [];

// Stand-in for Cloudflare's Turnstile siteverify endpoint.
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  if (String(input).startsWith("https://challenges.cloudflare.com/turnstile/v0/siteverify")) {
    verifications += 1;
    const token = init.body.get("response");
    return Response.json({ success: token === "human", action: "chat", hostname: "localhost" });
  }
  return realFetch(input, init);
};
let lastMessages = [];

async function readAsset(path) {
  const file = normalize(join(DIST, path));
  if (!file.startsWith(DIST)) return null;
  try {
    return { body: await readFile(file), type: TYPES[extname(file)] || "application/octet-stream" };
  } catch {
    return null;
  }
}

const env = {
  ASSETS: {
    async fetch(request) {
      const { pathname } = new URL(request.url ?? request);
      const asset = await readAsset(pathname === "/" ? "index.html" : pathname);
      if (!asset) return new Response("Not found", { status: 404 });
      return new Response(asset.body, { headers: { "content-type": asset.type } });
    },
  },
  AI: {
    async run(_model, input) {
      calls += 1;
      lastMessages = input.messages.slice(1);
      if (mode === "quota") throw new Error("4006: daily free allocation exceeded");
      const question = input.messages.at(-1).content;
      const reply =
        `**AI answer** to "${question}" (${lastMessages.length} messages). ` +
        "See [my projects](https://ada.example/projects) or [GitHub](https://github.com/example). " +
        '<img src="x" onerror="window.__xss = true">';
      const words = reply.split(/(?<= )/);
      const encoder = new TextEncoder();
      return new ReadableStream({
        async pull(controller) {
          const word = words.shift();
          if (word === undefined) {
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
            return;
          }
          await new Promise((r) => setTimeout(r, delay));
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ response: word })}\n\n`));
        },
      });
    },
  },
  // Keeps "email me the answer" questions so tests can read them back.
  DB: {
    async exec() {},
    prepare: (sql) => ({
      bind: (...args) => ({
        async run() {
          if (sql.startsWith("INSERT")) questions.push(args.slice(1));
        },
      }),
    }),
  },
  CHAT_LIMITER: {
    async limit() {
      return { success: mode !== "limited" };
    },
  },
};

const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);

  if (req.url === "/__test/mode") {
    let turnstile;
    ({ mode = "ok", delay = 15, turnstile = false } = JSON.parse(body.toString() || "{}"));
    if (turnstile) env.TURNSTILE_SECRET_KEY = "test-secret";
    else delete env.TURNSTILE_SECRET_KEY;
    calls = 0;
    questions.length = 0;
    verifications = 0;
    lastMessages = [];
    res.end("ok");
    return;
  }
  if (req.url === "/__test/state") {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ calls, lastMessages, verifications, questions }));
    return;
  }

  const request = new Request(`http://localhost:${PORT}${req.url}`, {
    method: req.method,
    headers: req.headers,
    body: body.length ? body : undefined,
  });
  const response = await worker.fetch(request, env);
  res.writeHead(response.status, Object.fromEntries(response.headers));
  if (response.body) for await (const chunk of response.body) res.write(chunk);
  res.end();
});

server.listen(PORT, () => console.log(`e2e server on http://localhost:${PORT}`));
