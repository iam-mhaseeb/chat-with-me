// Reads and checks config.yaml, so a typo stops the build with a clear message.

import { load } from "js-yaml";

const TEXT = ["name", "email", "tagline", "summary", "website", "avatar", "accent", "instructions", "newsletter", "booking", "turnstile_site_key"];
const EMAIL = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;

export function parseConfig(source) {
  const fail = (message) => {
    throw new Error(`config.yaml: ${message}`);
  };
  let data;
  try {
    data = load(source);
  } catch (err) {
    fail(`isn't valid YAML (${err.message})`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) fail("is empty");
  for (const key of Object.keys(data)) {
    if (![...TEXT, "suggestions", "links"].includes(key)) fail(`"${key}" isn't a setting. Check the spelling.`);
  }

  const config = {};
  for (const key of TEXT) {
    const value = data[key] ?? "";
    if (typeof value === "object") fail(`"${key}" must be text`);
    config[key] = String(value).trim();
  }
  if (!config.name) fail('"name" is required');
  if (!EMAIL.test(config.email)) fail('"email" must be an email address');
  if (config.accent && !/^#[0-9a-f]{6}$/i.test(config.accent)) fail('"accent" must be a hex colour in quotes, like "#3b6fd8"');
  if (config.avatar && !/^(https:\/\/|\/(?!\/))/.test(config.avatar)) fail('"avatar" must start with / (a file in public/) or https://');
  for (const key of ["website", "newsletter", "booking"]) {
    if (config[key] && !/^https?:\/\/\S+$/.test(config[key])) fail(`"${key}" must be a full address starting with https://`);
    config[key] = config[key].replace(/\/+$/, "");
  }

  const suggestions = data.suggestions ?? [];
  if (!Array.isArray(suggestions) || suggestions.some((q) => typeof q !== "string")) fail('"suggestions" must be a list of questions');
  config.suggestions = suggestions.map((q) => q.trim()).filter(Boolean);

  const links = data.links ?? [];
  if (!Array.isArray(links)) fail('"links" must be a list');
  config.links = links.map((link) => {
    if (!link?.label || !/^https?:\/\/\S+$/.test(link?.url ?? "")) fail('each of "links" needs a label and a url starting with https://');
    return { label: String(link.label), url: link.url };
  });
  return config;
}
