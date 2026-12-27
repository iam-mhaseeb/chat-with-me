// The chat page's HTML.

const escape = (text) =>
  String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function initials(name) {
  const words = name.split(/\s+/).filter(Boolean);
  return [words[0], words.length > 1 ? words.at(-1) : ""].map((w) => [...w][0] ?? "").join("").toUpperCase();
}

// Black or white, whichever reads better on the accent colour.
export function inkOn(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000000" : "#ffffff";
}

export function renderPage(config) {
  const { name, email, tagline, avatar, accent, website } = config;
  const badge = avatar ? `<img src="${escape(avatar)}" alt="">` : escape(initials(name));
  const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="32" fill="${accent || "#3b6fd8"}"/><path d="M18 24h28M18 34h18" stroke="${accent ? inkOn(accent) : "#fff"}" stroke-width="6" stroke-linecap="round"/></svg>`;
  const data = Object.entries({
    "avatar-url": avatar,
    initials: initials(name),
    "turnstile-sitekey": config.turnstile_site_key,
    newsletter: config.newsletter,
    booking: config.booking,
  })
    .filter(([, value]) => value)
    .map(([key, value]) => ` data-${key}="${escape(value)}"`)
    .join("");
  const chips = config.suggestions
    .map((q) => `<button type="button" class="chip" data-question="${escape(q)}">${escape(q)}</button>`)
    .join("\n        ");

  return `<!doctype html>
<html lang="en"${accent ? ` style="--accent: ${accent}; --accent-ink: ${inkOn(accent)}"` : ""}>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Chat with ${escape(name)}</title>
  <meta name="description" content="${escape(tagline || `Ask ${name} anything.`)}">
  <meta property="og:title" content="Chat with ${escape(name)}">
  <meta property="og:description" content="${escape(tagline || `Ask ${name} anything.`)}">
  <link rel="icon" href="data:image/svg+xml,${encodeURIComponent(icon)}">
  <link rel="stylesheet" href="/style.css">
</head>
<body>
  <main class="chat" id="chat" aria-label="Chat with ${escape(name)}"${data}>
    <header class="chat-hero">
      <span class="avatar avatar-lg" aria-hidden="true">${badge}</span>
      <div>
        <h1>Hi, I'm ${escape(name)}. <em>Ask me anything.</em></h1>
        <p class="chat-status" data-chat-status hidden>
          <span class="chat-status-dot" aria-hidden="true"></span>
          <span data-chat-status-text></span>
        </p>
      </div>
    </header>
    ${tagline ? `<p class="chat-tagline">${escape(tagline)}</p>` : ""}

    <ol class="chat-log" data-chat-log aria-live="polite"></ol>

    <div class="chat-suggestions" data-chat-suggestions>
        ${chips}
    </div>

    <div class="chat-dock">
      <div class="chat-turnstile" data-chat-turnstile></div>
      <form class="chat-form" data-chat-form>
        <label class="sr-only" for="chat-input">Your message</label>
        <textarea id="chat-input" name="message" rows="1" maxlength="1000" placeholder="Ask me anything…" autocomplete="off" required></textarea>
        <button type="submit" class="chat-send" data-chat-send aria-label="Send">
          <svg class="icon-send" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>
          <svg class="icon-stop" viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2"/></svg>
        </button>
      </form>
      <p class="chat-note">An AI answers, using only what I've written.${website ? ` <a href="${escape(website)}">Visit my website</a>` : ""}</p>
    </div>

    <noscript><p class="chat-noscript">The chat needs JavaScript. You can email me at <a href="mailto:${escape(email)}">${escape(email)}</a>.</p></noscript>
  </main>
  <script type="module" src="/chat/chat.js"></script>
</body>
</html>
`;
}
