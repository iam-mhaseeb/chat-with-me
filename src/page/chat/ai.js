// Wrapper around Chrome's built-in Prompt API (Gemini Nano, on device).
// https://developer.chrome.com/docs/ai/prompt-api

import { formatNotes, systemPrompt } from "./prompt.js";

const LANGUAGE_OPTIONS = {
  expectedInputs: [{ type: "text", languages: ["en"] }],
  expectedOutputs: [{ type: "text", languages: ["en"] }],
};

// Leave room for the conversation itself when deciding whether all content fits.
const CONVERSATION_RESERVE = 2500;

// "unavailable" | "downloadable" | "downloading" | "available"
export async function aiAvailability() {
  if (!("LanguageModel" in self)) return "unavailable";
  try {
    return await self.LanguageModel.availability(LANGUAGE_OPTIONS);
  } catch {
    return "unavailable";
  }
}

function quota(session) {
  return session.inputQuota ?? session.contextWindow ?? session.maxTokens ?? 4000;
}

async function measure(session, text) {
  const fn = session.measureInputUsage ?? session.measureContextUsage ?? session.countPromptTokens;
  if (fn) {
    try {
      return await fn.call(session, text);
    } catch {
      // fall through to the estimate
    }
  }
  return Math.ceil(text.length / 4);
}

export class Assistant {
  constructor(knowledge, retriever) {
    this.knowledge = knowledge;
    this.retriever = retriever;
    this.session = null;
    this.fullContext = false;
  }

  // Creates the session; only call when the model is already downloaded.
  async start() {
    const create = (notes) =>
      self.LanguageModel.create({
        ...LANGUAGE_OPTIONS,
        initialPrompts: [{ role: "system", content: systemPrompt(this.knowledge, notes) }],
      });

    const base = await create("");
    const notes = formatNotes(this.knowledge.sections);
    const needed = await measure(base, notes);
    if (needed + CONVERSATION_RESERVE < quota(base) - (base.inputUsage ?? base.contextUsage ?? 0)) {
      base.destroy();
      this.session = await create(notes);
      this.fullContext = true;
    } else {
      // Too much content for one prompt: send only the most relevant sections with each question.
      this.session = base;
      this.fullContext = false;
    }
  }

  async buildPrompt(question) {
    if (this.fullContext) return question;
    const hits = await this.retriever.search(question, 4);
    return `NOTES:\n${formatNotes(hits.map((h) => h.section))}\n\nVisitor: ${question}`;
  }

  // Streams the answer, calling onText with the full text so far.
  async ask(question, onText, signal) {
    const input = await this.buildPrompt(question);
    let text = "";
    const stream = this.session.promptStreaming(input, { signal });
    for await (const chunk of stream) {
      // Older Chrome versions streamed the whole response so far instead of deltas.
      text = text && chunk.startsWith(text) ? chunk : text + chunk;
      onText(text);
    }
    return text;
  }

  // Starts the conversation over, e.g. after the context window overflowed.
  async reset() {
    this.session?.destroy();
    this.session = null;
    await this.start();
  }
}
