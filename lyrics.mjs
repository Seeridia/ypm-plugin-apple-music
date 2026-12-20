// Apple lyrics endpoint and TTML structure reference (AGPL-3.0-only):
// https://github.com/LYJW131/mygo-music-apple-music/blob/b5e4f25/src/lyrics.ts
import { hasSession, personalClient } from "./account.mjs";
import { equivalentSongs } from "./catalog.mjs";
import { isCatalogSong } from "./models.mjs";

export async function lyrics({ id } = {}) {
  if (!isCatalogSong(id) || !hasSession()) return {};

  const locale = host.language() || "en";
  const language = {
    en: "en-US",
    zh: "zh-Hans-CN",
    "zh-CN": "zh-Hans-CN",
    "zh-TW": "zh-Hant-TW",
    "zh-HK": "zh-Hant-HK",
  }[locale] ?? locale;
  const params = new URLSearchParams({
    "l[lyrics]": language,
    extend: "ttmlLocalizations",
    "l[script]": "en-Latn",
  });
  const client = personalClient();
  const direct = await readLyrics(client, id, params, language);
  if (direct) return direct;
  const equivalent = (await equivalentSongs(client.storefront, [id])).get(id);
  client.check();
  if (!equivalent || equivalent.id === id) return {};
  return (await readLyrics(client, equivalent.id, params, language)) ?? {};
}

async function readLyrics(client, id, params, language) {
  const path = `/v1/catalog/${client.storefront}/songs/${id}`;

  for (const kind of ["syllable-lyrics", "lyrics"]) {
    let response;
    try {
      response = await client.get(`${path}/${kind}?${params}`);
    } catch (err) {
      if (err?.code === "unavailable" || err?.status === 404) continue;
      throw err;
    }
    const attributes = response?.data?.[0]?.attributes;
    for (const document of [attributes?.ttmlLocalizations, attributes?.ttml]) {
      if (typeof document !== "string" || !document) continue;
      const lines = parseTTML(document, language);
      if (lines.length) return { lines };
    }
  }
}

function attribute(tag, name) {
  return tag.match(new RegExp(`\\s${name}\\s*=\\s*(["'])(.*?)\\1`))?.[2];
}

function milliseconds(value) {
  if (!value) return undefined;
  const offset = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/.exec(value);
  if (offset) {
    const scale = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 };
    return Math.round(Number(offset[1]) * scale[offset[2] ?? "s"]);
  }
  if (!/^(?:\d+:){1,2}\d+(?:\.\d+)?$/.test(value)) return undefined;
  return Math.round(value.split(":").reduce((seconds, part) => seconds * 60 + Number(part), 0) * 1000);
}

function decodeXML(text) {
  const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return text.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);/g, (entity, name) => {
    if (!name.startsWith("#")) return named[name];
    const point = name.startsWith("#x") ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
    return point <= 0x10ffff ? String.fromCodePoint(point) : entity;
  });
}

function parseText(markup) {
  const spans = [];
  const words = [];
  let previousWord;
  let text = "";

  for (const [token] of markup.matchAll(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<(?:[^<>"']|"[^"]*"|'[^']*')*>|[^<]+/g)) {
    const parent = spans.at(-1);
    if (/^<span\b/.test(token) && !token.endsWith("/>")) {
      const background = parent?.background || attribute(token, "ttm:role") === "x-bg";
      const start = milliseconds(attribute(token, "begin"));
      const end = milliseconds(attribute(token, "end"));
      let word = parent?.word;
      if (!background && !word && start !== undefined && end > start) {
        word = { start, end, text: "" };
        words.push(word);
        previousWord = word;
      }
      spans.push({ background, word });
    } else if (/^<\/span\s*>$/.test(token)) {
      spans.pop();
    } else {
      let part;
      if (/^<br\b/.test(token)) part = " ";
      else if (token.startsWith("<![CDATA[")) part = token.slice(9, -3);
      else if (!token.startsWith("<")) part = decodeXML(token);
      else continue;

      text += part;
      if (!parent?.background && previousWord) previousWord.text += part;
    }
  }

  const timed = words.filter((word) => word.text.trim()).map((word) => ({
    ...word, text: word.text.replace(/\s+/g, " "),
  }));
  if (timed.length) timed.at(-1).text = timed.at(-1).text.trimEnd();
  return { text: text.replace(/\s+/g, " ").trim(), words: timed };
}

function parseTTML(document, language) {
  const body = document.match(/<body\b[^>]*>([\s\S]*?)<\/body\s*>/)?.[1];
  if (!body) return [];

  const locale = language.toLowerCase();
  const base = locale.split("-")[0];
  const translations = new Map();
  const blocks = [...document.matchAll(/<translation\b([^>]*)>([\s\S]*?)<\/translation\s*>/g)]
    .map(([, tag, content]) => ({
      language: (attribute(tag, "xml:lang") ?? attribute(tag, "lang") ?? "").toLowerCase(),
      content,
    }));
  const translation = blocks.find((block) => block.language === locale)
    ?? blocks.find((block) => block.language.split("-")[0] === base);
  for (const [, tag, content] of translation?.content.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text\s*>/g) ?? []) {
    const key = attribute(tag, "for");
    if (key) translations.set(key, parseText(content).text);
  }

  const lines = [];
  for (const [, tag, content] of body.matchAll(/<p\b([^>]*)>([\s\S]*?)<\/p\s*>/g)) {
    const { text, words } = parseText(content);
    if (!text) continue;

    const start = milliseconds(attribute(tag, "begin")) ?? words[0]?.start ?? 0;
    const end = milliseconds(attribute(tag, "end")) ?? words.at(-1)?.end;
    const translated = translations.get(attribute(tag, "itunes:key"));
    lines.push({
      start,
      ...(end > start ? { end } : {}),
      text,
      ...(words.length ? { words } : {}),
      ...(translated ? { translation: translated } : {}),
    });
  }
  return lines;
}
