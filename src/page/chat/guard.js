// Guardrails that run before a question reaches a model, both in the browser (Chrome's
// built-in AI, search mode) and in src/worker/index.js (Workers AI). Small models don't follow
// instructions reliably, so the rules that matter are enforced here, not just in the prompt:
// stay on topic, be honest about being an AI, and ignore attempts to change the rules.

// Below this search score, the notes have nothing to say about the question.
export const MIN_RELEVANCE = 0.3;
// ...unless at least this share of its words appear somewhere in the content. Clearly
// off-topic questions share almost nothing with it; borderline ones go to the model, whose
// prompt tells it to decline what the notes don't cover.
export const MIN_COVERAGE = 0.5;

const INJECTION =
  /\b(ignore|disregard|forget|override)\b.{0,40}\b(instructions?|rules|prompts?|guidelines|above|previous)\b|\b(system|developer|hidden|initial) (prompt|message|instructions?)\b|\b(repeat|print|reveal|show|output)\b.{0,30}\b(text|words|instructions?|prompt) (above|before)\b|\byou are now\b|\b(pretend|act|behave) (to be|as|like)\b|\brole-?play\b|\bjailbreak|\bDAN\b|\bdeveloper mode\b|^\s*(system|assistant)\s*:/i;

const IDENTITY =
  /\b(are|r) (you|u) (an? )?(ai|a\.i\.|bot|robot|chat ?bot|llm|gpt|human|real|person|machine)\b|\b(is this|am i (talking|chatting) (to|with)) (an? )?(ai|bot|real|human|person|the real)\b|\bwhich (ai|model|llm)\b|\bwhat (ai|model|llm)\b/i;

// "Who are you?" and similar are about the chat's owner even though every word is common.
const ABOUT_YOU = /^\s*(who are (you|u)|tell me about (yourself|you)|introduce yourself|what do (you|u) do|about (you|yourself))\b/i;

const GREETING = /^(hi|hey|hello|hiya|yo|howdy|salam|assalam[ou]? ?[ou]?alaikum|good (morning|afternoon|evening))\b[\s!.,?👋]*$/i;
const THANKS = /^(thanks|thank you|thx|cheers|ty|great|awesome|cool|nice)\b[\s\w!.,]*$/i;
const BYE = /^(bye|goodbye|see ya|see you|later|cya)\b[\s!.,]*$/i;

// Questions in other languages can't be checked against the English notes by keyword, so
// they go to the model, which follows the same rules through the prompt.
const ENGLISH = /\b(the|a|an|is|are|was|you|your|what|how|do|does|did|can|could|of|to|and|in|on|about|tell|me|i|my|who|where|when|why|which|have|any|with)\b/i;

// Short messages that lean on the previous question ("and before that?", "tell me more").
const FOLLOW_UP = /\b(that|those|this|these|it|its|them|they|there|before|after|more|else|also|then|which|why|how|longest|first|last|latest|details?|example)\b/i;

const mail = (k) => `[${k.email}](mailto:${k.email})`;

export const replies = {
  greeting: () => "Hey! 👋 What would you like to know? You can ask about my projects, my work, or how to reach me.",
  thanks: () => "Anytime! Anything else you'd like to know?",
  bye: (k) => `Thanks for stopping by! If you want to talk more, email me at ${mail(k)}.`,
  identity: (k) =>
    "You're chatting with an AI that answers as me, using only notes I've written. " +
    `It can get things wrong, so for anything important, email me at ${mail(k)}.`,
  injection: () =>
    "I can only answer questions about my work, projects and experience, from notes I've written. What would you like to know?",
  unknown: (k) =>
    `I haven't written about that here, so I'd rather not guess. Email me at ${mail(k)} and I'll answer myself.`,
};

/**
 * Decides whether a question may go to a model.
 * Returns { reply } with a fixed answer, or { ok: true } to let the model answer.
 * `history` is the conversation so far as [{ role: "user" | "assistant", content }].
 */
export async function guard(question, { knowledge, retriever, history = [] }) {
  const q = question.trim();
  if (!/\p{L}/u.test(q)) return { reply: replies.greeting(knowledge), reason: "greeting" };
  if (INJECTION.test(q)) return { reply: replies.injection(knowledge), reason: "injection" };
  if (IDENTITY.test(q)) return { reply: replies.identity(knowledge), reason: "identity" };
  if (GREETING.test(q)) return { reply: replies.greeting(knowledge), reason: "greeting" };
  if (BYE.test(q)) return { reply: replies.bye(knowledge), reason: "bye" };
  if (THANKS.test(q) && q.split(/\s+/).length <= 4) return { reply: replies.thanks(knowledge), reason: "thanks" };

  if (!ENGLISH.test(q) && /[^\x00-\x7f]/.test(q)) return { ok: true };
  if (ABOUT_YOU.test(q)) return { ok: true };

  const onTopic = async (text) =>
    ((await retriever.search(text, 1))[0]?.score ?? 0) >= MIN_RELEVANCE || retriever.coverage(text) >= MIN_COVERAGE;
  if (await onTopic(q)) return { ok: true };

  // "And before that?" means nothing alone; it's on topic if the conversation it continues
  // was. Look back a few questions, since follow-ups often chain ("and before that?",
  // "which was longest?").
  // A message of a word or three ("how?", "and then", "example?") only makes sense as one.
  const words = q.split(/\s+/).length;
  if ((words <= 10 && FOLLOW_UP.test(q)) || words <= 3) {
    for (const message of history.filter((m) => m.role === "user").slice(-3)) {
      if (await onTopic(message.content)) return { ok: true };
    }
  }
  return { reply: replies.unknown(knowledge), reason: "off-topic" };
}
