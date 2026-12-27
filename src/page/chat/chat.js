// Chat UI. Answers with Chrome's built-in AI when the visitor has it, otherwise with
// Workers AI via /api/chat, and falls back to quoting the most relevant part of the
// owner's own notes when neither is available.

import { marked } from "/vendor/marked.js";
import DOMPurify from "/vendor/purify.js";
import { Assistant, aiAvailability } from "./ai.js";
import { sendQuestion } from "./ask.js";
import { followUps, sourcesFor } from "./followups.js";
import { MIN_RELEVANCE, guard } from "./guard.js";
import { RemoteAssistant } from "./remote.js";
import { Retriever } from "./retrieval.js";

const root = document.getElementById("chat");
const log = root.querySelector("[data-chat-log]");
const form = root.querySelector("[data-chat-form]");
const input = form.querySelector("textarea");
const sendButton = root.querySelector("[data-chat-send]");
const suggestions = root.querySelector("[data-chat-suggestions]");
const status = root.querySelector("[data-chat-status]");
const statusText = root.querySelector("[data-chat-status-text]");

let knowledge = null;
let retriever = null;
let assistant = null;
let remote = new RemoteAssistant({ getToken: root.dataset.turnstileSitekey ? turnstileToken : null });
let busy = false;
let controller = null;
const SCROLL = matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
const asked = new Set();
const history = []; // [{ role, content }] for the guard's follow-up check

function render(markdown) {
  // Answers are text and links; images or forms in model output are dropped.
  const html = DOMPurify.sanitize(marked.parse(markdown, { breaks: false }), {
    FORBID_TAGS: ["img", "picture", "video", "audio", "iframe", "form", "input", "button", "style"],
  });
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const a of template.content.querySelectorAll("a[href^='http']")) {
    a.target = "_blank";
    a.rel = "noopener noreferrer";
  }
  return template.content;
}

// Cloudflare Turnstile bot check, only when a site key is configured. The widget stays
// invisible unless Cloudflare needs the visitor to click it. Resolves with a fresh token.
const TURNSTILE_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let turnstileWidget = null;
let turnstileWaiters = [];

function loadTurnstile() {
  loadTurnstile.promise ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = TURNSTILE_SRC;
    script.async = true;
    script.onload = () => resolve(self.turnstile);
    script.onerror = () => reject(new Error("Couldn't load the bot check"));
    document.head.append(script);
  });
  return loadTurnstile.promise;
}

async function turnstileToken() {
  const turnstile = await loadTurnstile();
  const token = new Promise((resolve, reject) => {
    turnstileWaiters.push({ resolve, reject });
    setTimeout(() => reject(new Error("Bot check timed out")), 60_000);
  });
  const settle = (method, value) => {
    for (const waiter of turnstileWaiters.splice(0)) waiter[method](value);
  };
  if (turnstileWidget === null) {
    turnstileWidget = turnstile.render(root.querySelector("[data-chat-turnstile]"), {
      sitekey: root.dataset.turnstileSitekey,
      action: "chat", // the Worker only accepts tokens from this widget's action
      appearance: "interaction-only",
      callback: (value) => settle("resolve", value),
      "error-callback": () => settle("reject", new Error("Bot check failed")),
    });
  } else {
    turnstile.reset(turnstileWidget); // tokens are single-use
  }
  return token;
}

function addMessage(role, content = "") {
  root.classList.add("has-messages");
  const item = document.createElement("li");
  item.className = `msg msg--${role}`;
  const body = document.createElement("div");
  body.className = "msg-body";
  if (role === "visitor") {
    const p = document.createElement("p");
    p.textContent = content;
    body.append(p);
  } else if (content) {
    body.replaceChildren(render(content));
  }
  item.append(body);
  log.append(item);
  item.scrollIntoView({ block: "end", behavior: SCROLL });
  return body;
}

function setStatus(mode, text) {
  status.hidden = false;
  status.dataset.mode = mode;
  statusText.textContent = text;
}

function setBusy(value) {
  busy = value;
  sendButton.setAttribute("aria-label", value ? "Stop" : "Send");
  sendButton.type = value ? "button" : "submit";
  root.classList.toggle("is-busy", value);
}

async function showSuggestions(question, answerText) {
  const questions = await followUps(retriever, {
    question,
    answer: answerText,
    asked,
    fallback: initialSuggestions,
  }).catch(() => initialSuggestions.filter((q) => !asked.has(q)).slice(0, 3));
  suggestions.replaceChildren();
  suggestions.setAttribute("aria-label", "Follow-up questions");
  for (const question of questions) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip";
    chip.dataset.question = question;
    chip.textContent = question;
    suggestions.append(chip);
  }
}

const initialSuggestions = [...suggestions.querySelectorAll("[data-question]")].map((b) => b.dataset.question);

function excerpt(markdown, limit = 900) {
  if (markdown.length <= limit) return markdown;
  const cut = markdown.lastIndexOf("\n\n", limit);
  return `${markdown.slice(0, cut > 200 ? cut : limit).trim()}\n\n…`;
}

async function searchAnswer(question) {
  const hits = await retriever.search(question, 3);
  if (!hits.length || hits[0].score < MIN_RELEVANCE) {
    return (
      "I haven't written about that here, sorry. " +
      `Try one of the suggestions below, or email me at [${knowledge.email}](mailto:${knowledge.email}) and I'll answer myself.`
    );
  }
  // A page overview only answers broad questions: prefer a specific entry that scores about as well.
  const overview = (hit) => hit.section.id.endsWith("-overview");
  if (overview(hits[0])) {
    const specific = hits.findIndex((hit) => !overview(hit) && hit.score >= hits[0].score * 0.9);
    if (specific > 0) hits.unshift(...hits.splice(specific, 1));
  }
  const [top, second] = hits;
  const picks = [top];
  if (
    second &&
    second.score >= top.score * 0.85 &&
    second.section.url === top.section.url &&
    !overview(top) &&
    !overview(second)
  ) {
    picks.push(second);
  }
  return picks.map(({ section }) => `**${section.title}**\n\n${excerpt(section.markdown)}`).join("\n\n");
}

// Answers with an AI model, streaming into body. Returns null when no model could answer.
async function aiAnswer(question, body, signal) {
  const onText = (text) => {
    body.classList.remove("is-typing");
    body.replaceChildren(render(text));
  };
  if (assistant?.session) {
    try {
      return await assistant.ask(question, onText, signal);
    } catch (err) {
      if (err.name === "AbortError") throw err;
      console.warn("On-device AI failed; trying the server.", err);
      assistant.reset().catch(() => (assistant = null));
    }
  }
  if (remote) {
    try {
      // Send the whole conversation (including search and fixed replies) so the Worker's
      // guard judges follow-ups the same way the page does.
      return await remote.ask(question, onText, signal, history);
    } catch (err) {
      if (err.name === "AbortError") throw err;
      console.warn("Server AI failed; answering from search.", err);
      // A rate limit is temporary; anything else (daily quota, no server) lasts the visit.
      if (err.status !== 429) {
        remote = null;
        if (!assistant) enterSearchMode();
      }
    }
  }
  return null;
}

async function answer(question) {
  asked.add(question);
  addMessage("visitor", question);
  const body = addMessage("host");
  body.classList.add("is-typing");
  setBusy(true);
  controller = new AbortController();
  let text = "";
  let verdict = {};
  try {
    verdict = await guard(question, { knowledge, retriever, history });
    if (verdict.reply) {
      await new Promise((r) => setTimeout(r, 350)); // a beat, so it reads like a reply
      text = verdict.reply;
    } else {
      text = await aiAnswer(question, body, controller.signal);
      if (text === null) {
        await new Promise((r) => setTimeout(r, 350));
        text = await searchAnswer(question);
      }
    }
    body.replaceChildren(render(text));
    if (!verdict.reply) await showSources(body, question, text);
    if (!verdict.reply) showNewsletter(body, question, text);
    // A declined question gets the "email me the answer" form; "email me" would just repeat it.
    if (verdict.reason === "off-topic" || (!verdict.reply && DECLINED.test(text))) showAsk(body, question);
    else if (!verdict.reply) showContact(body, question);
    history.push({ role: "user", content: question }, { role: "assistant", content: text });
  } catch (err) {
    if (err.name !== "AbortError") throw err;
  } finally {
    body.classList.remove("is-typing");
    if (!body.textContent.trim()) body.replaceChildren(render("_(stopped)_"));
    controller = null;
    setBusy(false);
    await showSuggestions(question, text);
    revealAnswer(body.parentElement);
  }
}

function submit(question) {
  question = question.trim();
  if (!question || busy || !retriever) return;
  input.value = "";
  autosize();
  answer(question);
}

// "Sources" links under an answer, for notes with a url in their settings. Skipped when it declined.
async function showSources(body, question, text) {
  if (/haven't written about/i.test(text)) return;
  const pages = await sourcesFor(retriever, { question, answer: text }).catch(() => []);
  if (!pages.length) return;
  const line = document.createElement("p");
  line.className = "msg-sources";
  line.append(Object.assign(document.createElement("span"), { textContent: "Sources" }));
  for (const { url, label } of pages) {
    line.append(Object.assign(document.createElement("a"), { href: url, textContent: label, target: "_blank", rel: "noopener" }));
  }
  body.append(line);
}

// Substack's subscribe form under the first answer about my writing, when a newsletter is set.
const WRITING = /\b(newsletter|substack|subscrib\w*|writ(e|es|ing|ten)|blog\w*|articles?|essays?)\b/i;
let newsletterShown = false;

function showNewsletter(body, question, text) {
  const url = root.dataset.newsletter;
  if (!url || newsletterShown || /haven't written about/i.test(text)) return;
  if (!WRITING.test(question) && !text.includes(url.replace(/^https?:\/\//, ""))) return;
  newsletterShown = true;
  const box = document.createElement("div");
  box.className = "msg-subscribe";
  box.append(
    Object.assign(document.createElement("iframe"), {
      src: `${url}/embed`,
      title: "Subscribe to my newsletter",
      loading: "lazy",
    }),
  );
  body.append(box);
}

// "Email me" (and "Book a call" when a booking link is set) under the first answer about
// hiring me or working together. The email is drafted with their question for context.
const WORK = [
  [/\b(consult\w*|freelanc\w*|contract\w*)\b/i, "Consulting enquiry"],
  [/\b(advis\w*|mentor\w*|coach\w*)\b/i, "Advising and mentoring"],
  [/\b(hire|hiring|recruit\w*|open to (new )?(work|roles?|jobs?|opportunit\w*)|job offer|full[- ]time role)\b/i, "Job opportunity"],
  [/\b(work(ing)? (together|with you)|collaborat\w*|partner(ship)?|are you available|availability)\b/i, "Working together"],
];
let contactShown = false;

function showContact(body, question) {
  const subject = WORK.find(([pattern]) => pattern.test(question))?.[1];
  const booking = root.dataset.booking;
  if (!subject || contactShown || !(knowledge.email || booking)) return;
  contactShown = true;
  const box = document.createElement("div");
  box.className = "msg-contact";
  box.append(Object.assign(document.createElement("p"), { textContent: "Want to talk about it?" }));
  const actions = document.createElement("div");
  actions.className = "msg-contact-actions";
  if (knowledge.email) {
    const greeting = `Hi ${knowledge.author.split(" ")[0]},\n\nI asked your chat: "${question}"\n\n`;
    const href = `mailto:${knowledge.email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(greeting)}`;
    actions.append(Object.assign(document.createElement("a"), { href, className: "msg-contact-primary", textContent: "Email me" }));
  }
  if (booking) {
    actions.append(
      Object.assign(document.createElement("a"), { href: booking, target: "_blank", rel: "noopener", textContent: "Book a call" }),
    );
  }
  box.append(actions);
  body.append(box);
}

// When the chat has nothing on a question, offer to have me answer it by email. The visitor
// gives their address and the question is sent to me through /api/ask.
const DECLINED = /haven't written about/i;

function showAsk(body, question) {
  const box = document.createElement("div");
  box.className = "msg-ask";
  const prompt = Object.assign(document.createElement("p"), { textContent: "Want me to answer this myself?" });
  const open = Object.assign(document.createElement("button"), {
    type: "button",
    className: "msg-ask-open",
    textContent: "Email me the answer",
  });
  box.append(prompt, open);
  body.append(box);

  open.addEventListener("click", () => {
    const form = document.createElement("form");
    form.className = "msg-ask-form";
    const label = Object.assign(document.createElement("label"), { className: "sr-only", textContent: "Your email" });
    const field = Object.assign(document.createElement("input"), {
      type: "email",
      required: true,
      maxLength: 254,
      placeholder: "you@example.com",
      autocomplete: "email",
    });
    label.htmlFor = field.id = `ask-email-${Date.now()}`;
    const send = Object.assign(document.createElement("button"), { type: "submit", textContent: "Send" });
    const note = Object.assign(document.createElement("p"), {
      className: "msg-ask-note",
      textContent: "I'll use your email only to reply to this question.",
    });
    form.append(label, field, send, note);
    prompt.textContent = `I'll send you an answer to "${question.length > 80 ? `${question.slice(0, 77)}…` : question}".`;
    open.replaceWith(form);
    field.focus();

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = field.value.trim();
      send.disabled = field.disabled = true;
      send.textContent = "Sending…";
      try {
        await sendQuestion({ question, email, getToken: root.dataset.turnstileSitekey ? turnstileToken : null });
        prompt.textContent = `Thanks! I'll reply to ${email} soon.`;
        form.remove();
      } catch (err) {
        console.warn("Sending the question failed.", err);
        send.disabled = field.disabled = false;
        send.textContent = "Send";
        note.textContent =
          err.status === 429
            ? "That's a lot of requests. Try again in a minute."
            : `Couldn't send that. Email me directly at ${knowledge.email} instead.`;
        note.classList.add("is-error");
      }
    });
  });
}

// Shows the answer and its follow-up questions together when they fit above the composer;
// otherwise scrolls to the start of the answer so it can be read from the top.
function revealAnswer(item) {
  const dock = root.querySelector(".chat-dock").getBoundingClientRect().height;
  const view = window.innerHeight;
  const span = suggestions.getBoundingClientRect().bottom - item.getBoundingClientRect().top;
  const fits = span <= view - dock - 16;
  (fits ? suggestions : item).scrollIntoView({ block: fits ? "end" : "start", behavior: SCROLL });
}

function autosize() {
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
}

form.addEventListener("submit", (e) => {
  e.preventDefault();
  submit(input.value);
});

sendButton.addEventListener("click", (e) => {
  if (busy) {
    e.preventDefault();
    controller?.abort();
  }
});

input.addEventListener("input", autosize);
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    submit(input.value);
  }
});

suggestions.addEventListener("click", (e) => {
  const chip = e.target.closest("[data-question]");
  if (chip) submit(chip.dataset.question);
});

function enterSearchMode() {
  setStatus("search", "Search mode · answers quoted from my notes");
  // Semantic search improves quoted answers; load it once the page is idle.
  (self.requestIdleCallback || setTimeout)(() => retriever.loadEmbeddings());
}

async function init() {
  setStatus("loading", "Getting ready…");
  try {
    const res = await fetch("/chat/knowledge.json");
    knowledge = await res.json();
  } catch (err) {
    setStatus("error", "Couldn't load my notes. Try refreshing");
    console.error(err);
    return;
  }
  retriever = new Retriever(knowledge.sections);

  // Only use Chrome's model when it's already on the device; the server covers everyone else.
  if ((await aiAvailability()) === "available") {
    try {
      const candidate = new Assistant(knowledge, retriever);
      await candidate.start();
      assistant = candidate;
      setStatus("ai", "AI · running on your device");
      return;
    } catch (err) {
      console.warn("Could not start on-device AI.", err);
    }
  }
  setStatus("ai", "AI · answers from my notes");
}

init();
