# Chat with me

**Create an AI version of yourself that people can actually chat with.**

Write a few notes about your work, your projects and your story. Visitors ask whatever they want to know, and your AI answers as you, from what you wrote. When it doesn't have an answer, they can leave the question for the real you.

It's open source, runs on your own Cloudflare account and works on the free plan. Share it as a link or put it on your website.

![The chat page answering a question about a project](docs/chat.png)

## Deploy it

You need a GitHub account and a free Cloudflare account. There are no keys to fill in.

1. [Fork this repo](https://github.com/iam-mhaseeb/chat-with-me/fork) on GitHub.
2. In your fork, edit [`config.yaml`](config.yaml) (your name, email and suggested questions) and the files in [`content/`](content) (what the chat knows). Until you do, the chat answers as Sam Rivera, who is made up.
3. In the [Cloudflare dashboard](https://dash.cloudflare.com/?to=/:account/workers-and-pages), choose **Create application**, then **GitHub**, and pick your fork.
4. Keep the name `chat-with-me` and the suggested settings, and deploy. Cloudflare creates the storage and database, and puts the chat online at a `workers.dev` address.

Cloudflare rebuilds the chat whenever you commit to your fork.

**Everything in `config.yaml` and `content/` is public.** The page downloads your notes so it can search them, so don't put anything there that you wouldn't publish. That includes your email address.

### Get updates

Press **Sync fork** on your fork's GitHub page. Cloudflare then rebuilds the chat. If you and this repo changed the same lines, GitHub asks you to sort out the conflict first. Choose **Open pull request**, not **Discard commits**, which would delete your changes.

### Quick deploy

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/iam-mhaseeb/chat-with-me)

One click, but no updates: Cloudflare makes a separate copy of this repo in your GitHub or GitLab account, so there's no **Sync fork** later. Once it's online, edit `config.yaml` and `content/` in that copy.

## Write your notes

Each markdown file in `content/` is a page of notes. Add, rename or delete files as you like.

```markdown
---
title: Projects
description: Things I've built.
url: https://example.com/projects
---

## Things I'm building

### Tidepool

*Live · 2025*

A shared to-do list for small teams.
```

- **Use plenty of headings.** Each `##` or `###` becomes a separate answer.
- **Write as "I".** When the AI isn't available, the chat quotes your notes word for word.
- **Start projects and jobs with a line in italics**, like `*Live · 2025*`. The chat then suggests them as follow-up questions. Name jobs `Company — Role`.
- The settings between the `---` lines are optional. `url` is a page on your website, shown as the source under answers.

If something in `config.yaml` is wrong, the build stops and says what to fix. The version already online stays up.

## Put it on your website

Link to it, or embed it:

```html
<iframe src="https://chat-with-me.YOUR-NAME.workers.dev" title="Chat with me" style="width: 100%; height: 640px; border: 0"></iframe>
```

To use your own domain, open the Worker in the Cloudflare dashboard and add one under **Settings → Domains & Routes**.

## How it answers

Each question goes to the first of these that works:

1. **Chrome's built-in AI**, if the visitor already has it. It runs on their device.
2. **Cloudflare Workers AI**, with only the notes that match the question.
3. **Search.** The chat quotes the best matching part of your notes.

Some questions never reach a model. Greetings, "are you an AI?", attempts to change the rules and questions your notes don't cover get fixed replies. AI can still make mistakes, so try your chat with real questions before you share it.

### What it costs

Workers AI includes 10,000 Neurons a day for free. On the Workers Free plan, the chat switches to search when they run out and you aren't charged. On Workers Paid, use above that is billed, see [Cloudflare's prices](https://developers.cloudflare.com/workers-ai/platform/pricing/).

To keep use low, answers to suggested questions are cached for 7 days, answers have a maximum length, and each visitor can send 10 messages a minute.

## Optional extras

### Get visitors' questions by email

When the chat has no answer, visitors can leave their email address and ask you to reply. Their question is saved in the `chat-with-me-questions` database. You can read it in the Cloudflare dashboard under **Storage & databases → D1**, in the `questions` table.

To get an email too:

1. Create a [Resend](https://resend.com) account with the same email address as in `config.yaml`.
2. Create an API key there.
3. In the Cloudflare dashboard, open the Worker and add a secret named `RESEND_API_KEY` under **Settings → Variables and Secrets**.

Reply to the email and your answer goes straight to the visitor. To send from your own domain, verify it in Resend and add a secret named `ASK_FROM` with the address to send from.

Saved questions are deleted after 90 days, the next time someone uses the chat.

### Stop bots

[Turnstile](https://developers.cloudflare.com/turnstile/) is Cloudflare's free bot check. Most visitors never see it.

1. Create a Turnstile widget in the Cloudflare dashboard and add your chat's address to its hostnames.
2. Put its site key in `config.yaml` as `turnstile_site_key`, and commit.
3. Add its secret key to the Worker as a secret named `TURNSTILE_SECRET_KEY`.

Do both step 2 and step 3. With only the secret key, visitors get search answers.

### Newsletter and booking links

In `config.yaml`, `newsletter` adds a Substack subscribe box under the first answer about your writing. `booking` adds a "Book a call" button when someone asks about working with you.

## Privacy

Chats aren't saved in a database. The exceptions are answers to your suggested questions, which are cached, and questions that visitors ask you to answer by email. In search mode, the page downloads a small search model from jsDelivr and Hugging Face.

## Run it on your computer

You need Node 22.19 or newer and a Cloudflare account, because the AI runs on Cloudflare even during development.

```bash
npm install
```

```bash
npm run dev
```

To deploy from your computer instead, run `npm run deploy`.

### Tests

`npm test` runs the unit tests. For the browser tests, run `npx playwright install chromium` once, then `npm run test:e2e`. They use their own notes, so your changes to `content/` don't affect them.

### Where things are

| Path | What it does |
|---|---|
| `config.yaml`, `content/` | You: settings and notes |
| `public/` | Your files, such as a photo for `avatar` |
| `scripts/` | Turns your notes into the page and a list of searchable sections |
| `src/page/` | The chat page: interface, search, fixed replies and the AI's instructions |
| `src/worker/` | The Worker: AI answers, saved questions and the bot check |

To change the AI model, edit `MODEL` in [`src/worker/index.js`](src/worker/index.js).

## Licence

[MIT](LICENSE). The Figtree font has [its own licence](src/page/fonts/OFL-figtree.txt).
