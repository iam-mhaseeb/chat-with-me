// Builds the chat page and its notes into dist/. Wrangler runs this before `dev` and `deploy`.

import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parseConfig } from "./config.mjs";
import { buildKnowledge, parsePage } from "./knowledge.mjs";
import { renderPage } from "./page.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));

// `site` holds config.yaml, content/ and (optionally) public/.
export async function build({ site = REPO, out = join(REPO, "dist") } = {}) {
  const config = parseConfig(await readFile(join(site, "config.yaml"), "utf8"));
  const files = (await readdir(join(site, "content"))).filter((f) => f.endsWith(".md")).sort();
  const pages = await Promise.all(
    files.map(async (file) => parsePage(await readFile(join(site, "content", file), "utf8"), file.slice(0, -3))),
  );
  const knowledge = buildKnowledge(config, pages);
  if (knowledge.sections.length < 2) throw new Error("content/ has no notes yet. Add a markdown file with some text.");

  await rm(out, { recursive: true, force: true });
  await mkdir(join(out, "vendor"), { recursive: true });
  await cp(join(site, "public"), out, { recursive: true, filter: (path) => !path.endsWith(".gitkeep") }).catch((err) => {
    if (err.code !== "ENOENT") throw err;
  });
  const page = join(REPO, "src/page");
  const modules = join(REPO, "node_modules");
  await Promise.all([
    cp(join(page, "chat"), join(out, "chat"), { recursive: true }),
    cp(join(page, "fonts"), join(out, "fonts"), { recursive: true }),
    cp(join(page, "style.css"), join(out, "style.css")),
    cp(join(modules, "marked/lib/marked.esm.js"), join(out, "vendor/marked.js")),
    cp(join(modules, "dompurify/dist/purify.es.mjs"), join(out, "vendor/purify.js")),
    writeFile(join(out, "index.html"), renderPage(config)),
  ]);
  await writeFile(join(out, "chat/knowledge.json"), JSON.stringify(knowledge));
  return { sections: knowledge.sections.length, files: files.length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { sections, files } = await build();
    console.log(`Built the chat from ${files} files in content/ (${sections} sections).`);
  } catch (err) {
    console.error(`\nBuild stopped. ${err.message}\n`);
    process.exit(1);
  }
}
