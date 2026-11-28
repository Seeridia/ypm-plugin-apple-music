import assert from "node:assert/strict";

const webOrigin = "https://music.apple.com";
const apiOrigin = "https://amp-api.music.apple.com";
const userAgent =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";

async function fetchText(url) {
  const response = await fetch(url, {
    headers: { "User-Agent": userAgent },
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, 200, `${url} returned HTTP ${response.status}`);
  return response.text();
}

async function findDeveloperToken() {
  const page = await fetchText(`${webOrigin}/us/browse`);
  const scripts = [
    ...new Set(page.match(/\/assets\/index[~-][^"'\s]+\.js/g) ?? []),
  ].slice(0, 12);

  for (const path of scripts) {
    const script = await fetchText(webOrigin + path);
    const token = script.match(/eyJ[\w-]{10,}\.[\w-]+\.[\w-]+/)?.[0];
    if (token) return token;
  }
  throw new Error("Apple Music web player developer token was not found");
}

const token = await findDeveloperToken();
for (const [country, term] of [["us", "One More Time"], ["cn", "周杰伦"]]) {
  const catalogUrl = new URL(`${apiOrigin}/v1/catalog/${country}/search`);
  catalogUrl.searchParams.set("term", term);
  catalogUrl.searchParams.set("types", "songs");
  catalogUrl.searchParams.set("limit", "3");

  const response = await fetch(catalogUrl, {
    headers: {
      Authorization: `Bearer ${token}`,
      Origin: webOrigin,
      Referer: `${webOrigin}/`,
      "User-Agent": userAgent,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, 200, `Apple Music ${country} catalog returned HTTP ${response.status}`);
  const catalog = await response.json();
  assert.ok(catalog.results?.songs?.data?.length > 0, `Apple Music ${country} catalog returned no songs`);
}

console.log("PASS: web player token extracted; Apple Music US and CN catalog searches returned songs");
