// What to show after each answer: follow-up questions built from the owner's own projects and
// jobs (sections with a meta line), so every suggestion is answerable, and the pages the
// answer drew on.

const norm = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const leaf = (title) => title.split(" › ").pop().trim();
const job = (name) => name.match(/^(.+?) — (.+)$/);

// Sections scoring below this for the question aren't really related to it.
const MIN_RELATED = 0.25;

// Where the answer first mentions a section's project, or company and role; -1 if it doesn't.
function mentionIndex(section, answer) {
  const said = ` ${norm(answer)} `;
  const name = leaf(section.title);
  const parts = (job(name) ? job(name).slice(1) : [name]).map((part) => said.indexOf(` ${norm(part)} `));
  return parts.every((i) => i >= 0) ? Math.min(...parts) : -1;
}

export function questionFor(section) {
  if (section.id.startsWith("contact")) return "How can I get in touch?";
  if (!section.meta) return null;
  const name = leaf(section.title);
  const role = job(name);
  if (role) return `What did you do as ${role[2]} at ${role[1]}?`;
  return `Tell me about ${name}`;
}

// Up to `limit` questions for after an answer, in order of preference: projects and jobs the
// answer mentions (in the order it mentions them), then ones related to the question, then
// others from the same page as what the answer showed, then `fallback` (the starter
// questions), then any other project or job.
// Skips questions already asked and sections the answer already showed in full.
export async function followUps(retriever, { question, answer = "", asked = [], fallback = [], limit = 3 }) {
  const seen = new Set([...asked].map(norm));
  const out = [];
  const add = (q) => {
    if (out.length < limit && q && !seen.has(norm(q))) {
      seen.add(norm(q));
      out.push(q);
    }
  };
  const shownInFull = (section) =>
    answer.includes(`**${section.title}**`) || norm(question).includes(norm(leaf(section.title)));
  const mention = (section) => mentionIndex(section, answer);

  const candidates = retriever.sections.filter((s) => questionFor(s) && !shownInFull(s));
  const mentioned = candidates.filter((s) => mention(s) >= 0).sort((a, b) => mention(a) - mention(b));
  for (const section of mentioned) add(questionFor(section));
  for (const { section, score } of await retriever.search(question, 12)) {
    if (score >= MIN_RELATED && candidates.includes(section)) add(questionFor(section));
  }
  const shownPages = new Set(retriever.sections.filter((s) => questionFor(s) && shownInFull(s)).map((s) => s.source));
  for (const section of candidates) if (shownPages.has(section.source)) add(questionFor(section));
  for (const q of fallback) add(q);
  for (const section of candidates) add(questionFor(section));
  return out;
}

// Up to `limit` pages ({ url, label }) behind an answer: pages of the sections it quotes or
// mentions, then of sections that match the question. Sections without a page are skipped.
export async function sourcesFor(retriever, { question, answer = "", limit = 3 }) {
  const pages = new Map();
  const add = (section) => {
    if (pages.size < limit && section.url && !pages.has(section.url)) {
      pages.set(section.url, { url: section.url, label: section.source });
    }
  };
  const quoted = retriever.sections.filter((s) => answer.includes(`**${s.title}**`));
  const mentioned = retriever.sections
    .filter((s) => questionFor(s) && mentionIndex(s, answer) >= 0)
    .sort((a, b) => mentionIndex(a, answer) - mentionIndex(b, answer));
  for (const section of [...quoted, ...mentioned]) add(section);
  for (const { section, score } of await retriever.search(question, 6)) if (score >= MIN_RELATED) add(section);
  return [...pages.values()];
}
