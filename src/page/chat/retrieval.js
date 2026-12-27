// Finds the sections of your notes that best answer a question.
// Keyword (BM25) scoring works immediately; once the small embedding model
// has loaded in the background, semantic similarity is blended in.

const TRANSFORMERS_URL = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.0";
const EMBEDDING_MODEL = "Xenova/all-MiniLM-L6-v2";

const STOPWORDS = new Set(
  ("a an and are as at be but by can could did do does for from had has have how i if in into is it its " +
    "me my of on or so than that the their them then there these they this to was we were what when where " +
    "which who why will with would you your yours about tell any some just more much also know use using used like " +
    "please thanks thank hey hi hello ok okay great cool really before after else again next go give got")
    .split(" "),
);

// Words visitors use that notes about yourself rarely do. Keys and values are stemmed.
const SYNONYMS = {
  experience: ["work", "career", "role", "engineer"],
  career: ["work", "role", "engineer"],
  job: ["work", "role", "engineer"],
  employer: ["work", "role"],
  stack: ["python", "language", "backend", "cloud", "frontend"],
  tech: ["python", "language", "backend", "cloud", "frontend"],
  technology: ["python", "language", "backend", "cloud", "frontend"],
  tool: ["python", "language", "backend", "cloud", "frontend"],
  skill: ["python", "language", "backend", "practice"],
  build: ["building", "built", "project"],
  right: ["now", "currently"],
  currently: ["now", "building"],
  project: ["building", "built", "product"],
  contact: ["email", "hello", "touch"],
  hire: ["contact", "email"],
  reach: ["contact", "email"],
  touch: ["contact", "email"],
};

export function tokenize(text) {
  return (text.toLowerCase().match(/[a-z0-9+#.]+/g) || [])
    .map((t) => t.replace(/^\.+|\.+$/g, ""))
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    .map(stem);
}

function stem(word) {
  if (word === "built") return "build";
  if (/[^a-z]/.test(word)) return word; // names like node.js, c#, 3d
  // Plural first, so "writings" and "writing" both end up as "writ".
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) word = word.slice(0, -1);
  if (word.length > 5 && word.endsWith("ing")) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith("ed")) return word.slice(0, -2);
  return word;
}

export class Retriever {
  constructor(sections) {
    this.sections = sections;
    this.docs = sections.map((s) => tokenize(`${s.title} ${s.title} ${s.source} ${s.text}`));
    this.avgLength = this.docs.reduce((n, d) => n + d.length, 0) / Math.max(this.docs.length, 1);
    this.docFreq = new Map();
    for (const doc of this.docs) {
      for (const term of new Set(doc)) this.docFreq.set(term, (this.docFreq.get(term) || 0) + 1);
    }
    this.embedder = null;
    this.vectors = null;
  }

  // Load the embedding model and embed every section. Safe to call repeatedly.
  loadEmbeddings() {
    this.embeddingsReady ??= (async () => {
      try {
        const { pipeline } = await import(TRANSFORMERS_URL);
        this.embedder = await pipeline("feature-extraction", EMBEDDING_MODEL, { dtype: "q8" });
        const inputs = this.sections.map((s) => `${s.title}. ${s.text}`.slice(0, 1000));
        const output = await this.embedder(inputs, { pooling: "mean", normalize: true });
        this.vectors = output.tolist();
        return true;
      } catch (err) {
        console.warn("Semantic search unavailable, using keyword search only.", err);
        this.embedder = null;
        return false;
      }
    })();
    return this.embeddingsReady;
  }

  idf(term) {
    const n = this.docs.length;
    const df = this.docFreq.get(term) || 0;
    return Math.log(1 + (n - df + 0.5) / (df + 0.5));
  }

  // BM25 score per section, plus how much of the question (weighted by word rarity) it covers.
  // A question word counts as covered when the section has it or one of its synonyms.
  bm25(queryTerms) {
    const k1 = 1.4;
    const b = 0.75;
    const groups = [...new Set(queryTerms)].map((term) => [term, ...(SYNONYMS[term] || []).map(stem)]);
    const totalIdf = groups.reduce((sum, [term]) => sum + this.idf(term), 0);
    return this.docs.map((doc) => {
      let score = 0;
      let covered = 0;
      for (const group of groups) {
        let best = 0;
        for (const [i, term] of group.entries()) {
          const tf = doc.filter((t) => t === term).length;
          if (!tf) continue;
          const weight = i === 0 ? 1 : 0.6;
          const idf = this.idf(term);
          best += (weight * idf * tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * doc.length) / this.avgLength));
        }
        if (best) {
          score += best;
          covered += this.idf(group[0]);
        }
      }
      return { score, coverage: totalIdf ? covered / totalIdf : 0 };
    });
  }

  // Share of the question's words that appear anywhere in the content, directly or as a
  // synonym. Catches questions that span several sections or use conversational words.
  coverage(query) {
    const terms = [...new Set(tokenize(query))];
    if (!terms.length) return 0;
    const found = terms.filter((t) => [t, ...(SYNONYMS[t] || []).map(stem)].some((x) => this.docFreq.has(x)));
    return found.length / terms.length;
  }

  // Returns [{section, score}] best first; score is roughly 0..1.
  async search(query, limit = 4) {
    const keyword = this.bm25(tokenize(query));
    const maxKeyword = Math.max(...keyword.map((k) => k.score), 0);
    let semantic = null;
    if (this.vectors && this.embedder) {
      try {
        const q = (await this.embedder(query, { pooling: "mean", normalize: true })).tolist()[0];
        semantic = this.vectors.map((v) => v.reduce((sum, x, i) => sum + x * q[i], 0));
      } catch {
        semantic = null;
      }
    }
    return this.sections
      .map((section, i) => {
        const { score: raw, coverage } = keyword[i];
        // Matching one word of a question shouldn't count as an answer, so weight by coverage.
        const kw = maxKeyword ? (raw / maxKeyword) * coverage ** 2 : 0;
        const score = semantic ? 0.7 * semantic[i] + 0.3 * kw : kw * Math.min(1, maxKeyword / 3);
        return { section, score };
      })
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }
}
