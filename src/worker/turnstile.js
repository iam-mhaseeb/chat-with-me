// Bot check for /api/chat with Cloudflare Turnstile. A visitor proves they're human once, then
// gets a signed one-hour session cookie so later messages don't need a new challenge.
// https://developers.cloudflare.com/turnstile/get-started/server-side-validation/

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
export const SESSION_COOKIE = "chat_session";
export const SESSION_SECONDS = 60 * 60;

const encoder = new TextEncoder();

async function sign(secret, data) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(`chat-session:${secret}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(data)));
  return btoa(String.fromCharCode(...mac)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function sameString(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function readCookie(request, name) {
  for (const part of (request.headers.get("Cookie") || "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return "";
}

export async function sessionCookie(secret, now = Date.now()) {
  const expires = Math.floor(now / 1000) + SESSION_SECONDS;
  const value = `${expires}.${await sign(secret, String(expires))}`;
  return `${SESSION_COOKIE}=${value}; Path=/api/chat; Max-Age=${SESSION_SECONDS}; HttpOnly; Secure; SameSite=Strict`;
}

export async function hasSession(request, secret, now = Date.now()) {
  const [expires, mac] = readCookie(request, SESSION_COOKIE).split(".");
  if (!expires || !mac || Number(expires) * 1000 <= now) return false;
  return sameString(mac, await sign(secret, expires));
}

// Checks a widget token with Cloudflare. It must have passed, come from the chat's widget
// (action "chat") and been issued on this site's hostname.
export const ACTION = "chat";

export async function verifyToken(secret, token, { ip, hostname }) {
  if (typeof token !== "string" || !token || token.length > 2048 || !hostname) return false;
  const body = new FormData();
  body.append("secret", secret);
  body.append("response", token);
  if (ip) body.append("remoteip", ip);
  try {
    const res = await fetch(SITEVERIFY, { method: "POST", body, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return false;
    const outcome = await res.json();
    return outcome.success === true && outcome.action === ACTION && outcome.hostname === hostname;
  } catch {
    return false;
  }
}
