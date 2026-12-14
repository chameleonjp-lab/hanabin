import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const home = "https://chameleonjp.com/hanabin/";
const prefix = '<!doctype html>\n<html lang="ja">\n  <head>\n    <meta charset="utf-8" />\n';

// Only the literal head slot we stamp is evidence, never a comment, script or body hit.
function validTemplate(html, count) {
  // Count encoded duplicates too, but never accept an encoded tag as the stamp.
  const labels = html.replace(/&#(x[0-9a-f]+|\d+);?/giu, (_, token) => {
    const code = Number(token.replace(/^x/iu, "0x"));
    return code < 128 ? String.fromCharCode(code) : "\uFFFD";
  });
  return html.startsWith(prefix) && html.includes("</head>") && html.trimEnd().endsWith("</html>") &&
    (labels.match(/release-revision/giu)?.length ?? 0) === count;
}

export function stampRelease(html, sha) {
  if (typeof sha !== "string" || !/^[a-f0-9]{40}$/u.test(sha)) throw new Error("Invalid release commit");
  if (!validTemplate(html, 0)) throw new Error("Unexpected release template");
  return prefix + '    <meta name="release-revision" content="' + sha + '" />\n' + html.slice(prefix.length);
}

export async function publishedRevision(request) {
  const response = await request.get(home, {
    headers: { "Cache-Control": "no-cache" },
    failOnStatusCode: false,
    maxRedirects: 0,
  });
  try {
    if (response.url() !== home) return "Unexpected release URL";
    if (response.status() !== 200) return "HTTP " + response.status();
    const mime = response.headers()["content-type"]?.split(";")[0].trim().toLowerCase();
    if (mime !== "text/html") return "Expected release HTML";
    const html = await response.text();
    if (!validTemplate(html, 1)) return "Missing or ambiguous release marker";
    const tag = /^    <meta name="release-revision" content="([a-f0-9]{40})" \/>\n/u;
    return tag.exec(html.slice(prefix.length))?.[1] ?? "Invalid release marker";
  } finally {
    await response.dispose();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = "site/index.html";
  const sha = process.env.TARGET_SHA;
  if (readFileSync("site/release-revision.txt", "utf8") !== sha + "\n") throw new Error("Checkout mismatch");
  writeFileSync(file, stampRelease(readFileSync(file, "utf8"), sha));
}
