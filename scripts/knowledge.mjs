// Turns content/*.md into the sections the chat answers from.

import { load } from "js-yaml";

const HEADING = /^(#{1,3})\s+(.+?)\s*#*\s*$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const META_LINE = /^(\*|_)([^*_].*?)\1$/; // an entry's first line, like "*Live · 2026*"

export function plain(markdown) {
  return markdown
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/[*_`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// Splits optional YAML front matter from the markdown below it.
export function parsePage(source, slug) {
  const match = source.replace(/^\uFEFF/, "").match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  let meta = {};
  if (match) {
    try {
      meta = load(match[1]) ?? {};
    } catch (err) {
      throw new Error(`content/${slug}.md: the settings between the --- lines aren't valid YAML (${err.message})`);
    }
  }
  const title = String(meta.title ?? slug.replace(/[-_]+/g, " ").replace(/^./, (c) => c.toUpperCase()));
  return {
    slug,
    title,
    description: String(meta.description ?? ""),
    url: String(meta.url ?? ""),
    markdown: match ? match[2] : source,
  };
}

// Splits markdown at # to ### headings. A ### title keeps the ## it sits under.
export function splitSections(markdown, { source, url, prefix }) {
  const sections = [];
  let parent = "";
  let title = source;
  let body = [];
  let inFence = false;

  const flush = () => {
    const md = body.join("\n").trim();
    body = [];
    if (!md) return;
    const meta = md.split("\n")[0].trim().match(META_LINE);
    sections.push({
      id: `${prefix}-${sections.length}`,
      title,
      url,
      source,
      markdown: md,
      text: plain(md),
      meta: meta ? meta[2].trim() : "",
    });
  };

  for (const line of markdown.split(/\r?\n/)) {
    if (line.trim().startsWith("```")) inFence = !inFence;
    const heading = inFence ? null : line.match(HEADING);
    if (!heading) {
      if (inFence || !RULE.test(line)) body.push(line);
      continue;
    }
    flush();
    const text = plain(heading[2]);
    if (heading[1].length <= 2) {
      parent = text;
      title = text;
    } else {
      title = parent ? `${parent} › ${text}` : text;
    }
  }
  flush();
  return sections;
}

// A table of contents for a page, so broad questions ("your experience?") have an answer.
function overview({ slug, title, description, url }, sections) {
  const items = sections
    .filter((s) => s.title !== title)
    .map((s) => `- **${s.title}**${s.meta ? ` · ${s.meta}` : ""}`);
  if (items.length < 2) return [];
  const markdown = (description ? `${description}\n\n` : "") + items.join("\n");
  const text = `${slug.replace(/[-_]+/g, " ")} overview ${plain(markdown)}`;
  return [{ id: `${slug}-overview`, title, url, source: title, markdown, text, meta: "" }];
}

function contact({ email, links }) {
  const lines = [`- Email: [${email}](mailto:${email})`, ...links.map(({ label, url }) => `- [${label}](${url})`)];
  const markdown = `The best ways to reach me or follow my work:\n\n${lines.join("\n")}`;
  return {
    id: "contact-0",
    title: "Contact and links",
    url: "",
    source: "Contact",
    markdown,
    text: `contact get in touch reach hire email hello social links ${plain(markdown)}`,
    meta: "",
  };
}

export function buildKnowledge(config, pages) {
  const sections = pages.flatMap((page) => {
    const own = splitSections(page.markdown, { source: page.title, url: page.url, prefix: page.slug });
    return [...overview(page, own), ...own];
  });
  return {
    author: config.name,
    url: config.website,
    email: config.email,
    summary: config.summary || config.tagline,
    instructions: config.instructions,
    suggestions: config.suggestions,
    sections: [...sections, contact(config)],
  };
}
