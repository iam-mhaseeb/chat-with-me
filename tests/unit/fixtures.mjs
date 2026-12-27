// Small knowledge base shaped like /chat/knowledge.json.

const section = (id, title, source, url, markdown, meta = "") => ({
  id,
  meta,
  title,
  source,
  url,
  markdown,
  text: markdown.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`#]/g, ""),
});

export const knowledge = {
  author: "Ada Lovelace",
  url: "https://ada.example",
  email: "ada@example.com",
  summary: "Builds engines and writes about them.",
  instructions: "Mention the analytical engine when relevant.",
  suggestions: ["What are you building right now?"],
  sections: [
    section("home-0", "About me", "About", "/about", "I'm an engineer with 7+ years of experience building backend systems with Python and AWS."),
    section("home-1", "Now", "About", "/about", "- Building small software products\n- Experimenting with 3D printing"),
    // scripts/knowledge.mjs prefixes overview text with the page slug and "overview".
    {
      ...section("work-overview", "Where I've worked", "Where I've worked", "/experience", "Work history.\n\n- **Acme — Engineer** · 2020 – 2022"),
      text: "experience overview Work history. - Acme — Engineer · 2020 – 2022",
    },
    section("work-1", "Acme — Engineer", "Where I've worked", "/experience", "*2020 – 2022 · Remote*\n\nBuilt a Scrapy pipeline processing 4.5M records.", "2020 – 2022 · Remote"),
    section("work-2", "I work mostly with", "Where I've worked", "/experience", "Python · AWS · Django · Postgres · TypeScript"),
    section("work-3", "I work mostly with › The longer list", "Where I've worked", "/experience", "- **Languages:** Python · SQL\n- **Backend:** Django · FastAPI\n- **Cloud:** AWS · GCP\n- **Frontend:** React"),
    section("projects-1", "Things I'm building › Lantern", "Projects", "/projects", "*Live · 2026*\n\nReading lists, notes and book clubs.", "Live · 2026"),
    // scripts/knowledge.mjs adds contact keywords to the contact section's text.
    {
      ...section("contact-0", "Contact and links", "Contact", "", "The best ways to reach me:\n\n- Email: [ada@example.com](mailto:ada@example.com)"),
      text: "contact get in touch reach hire email hello social links The best ways to reach me: - Email: ada@example.com",
    },
  ],
};

// A ReadableStream of server-sent events, one event per item.
export function sseStream(events, { splitEvery = 0 } = {}) {
  let text = events.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join("");
  const encoder = new TextEncoder();
  const chunks = [];
  if (splitEvery) {
    for (let i = 0; i < text.length; i += splitEvery) chunks.push(text.slice(i, i + splitEvery));
  } else {
    chunks.push(text);
  }
  return new ReadableStream({
    pull(controller) {
      const next = chunks.shift();
      if (next === undefined) controller.close();
      else controller.enqueue(encoder.encode(next));
    },
  });
}
