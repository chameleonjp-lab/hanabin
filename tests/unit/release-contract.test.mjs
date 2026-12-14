import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_RULES,
  INPUT_SCHEMA_VERSION,
  MVP_RELEASE_VERSION,
  PROFILE_STORAGE_KEY,
  RELEASE_MANIFEST,
  RULE_VERSION,
  STORAGE_FORMAT_VERSION,
} from "../../src/config/index.js";

const projectRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const readProjectFile = (relativePath) => readFile(resolve(projectRoot, relativePath), "utf8");

test("M7 release identifiers are fixed and agree across rules, storage, and package", async () => {
  const packageJson = JSON.parse(await readProjectFile("package.json"));

  assert.equal(packageJson.version, MVP_RELEASE_VERSION);
  assert.equal(RELEASE_MANIFEST.releaseVersion, MVP_RELEASE_VERSION);
  assert.equal(RELEASE_MANIFEST.gameVersion, DEFAULT_RULES.gameVersion);
  assert.equal(RELEASE_MANIFEST.ruleVersion, DEFAULT_RULES.ruleVersion);
  assert.equal(RELEASE_MANIFEST.ruleVersion, RULE_VERSION);
  assert.equal(RELEASE_MANIFEST.inputSchemaVersion, INPUT_SCHEMA_VERSION);
  assert.equal(RELEASE_MANIFEST.storageFormatVersion, STORAGE_FORMAT_VERSION);
  assert.equal(RELEASE_MANIFEST.profileStorageKey, PROFILE_STORAGE_KEY);
  assert.equal(PROFILE_STORAGE_KEY, "hanabin:profile:v1");
  assert.equal(RELEASE_MANIFEST.runtimeDependencies, 0);
});

test("M7 Pages workflow deploys only an exact-sha CI-approved artifact", async () => {
  const workflow = await readProjectFile(".github/workflows/pages.yml");

  assert.match(workflow, /workflow_run:\s*[\s\S]*workflows:\s*\["CI Core",\s*"CI Browser"\]/u);
  assert.match(workflow, /workflow_dispatch:/u);
  assert.match(workflow, /actions:\s+read/u);
  assert.match(workflow, /pages:\s+write/u);
  assert.match(workflow, /id-token:\s+write/u);
  assert.match(workflow, /scripts\/check-ci-gate\.mjs/u);
  assert.match(workflow, /needs:\s+gate/u);
  assert.match(workflow, /ref:\s+\$\{\{\s*needs\.gate\.outputs\.target_sha\s*\}\}/u);
  assert.match(workflow, /actions\/configure-pages@[0-9a-f]{40}\s+#\s+v5/u);
  assert.match(workflow, /actions\/upload-pages-artifact@[0-9a-f]{40}\s+#\s+v4/u);
  assert.match(workflow, /actions\/deploy-pages@[0-9a-f]{40}\s+#\s+v4/u);
  assert.match(workflow, /path:\s+\.\/site/u);
  assert.doesNotMatch(workflow, /npm (?:ci|install)/u);
  assert.doesNotMatch(workflow, /^\s+push:/mu);
});

test("public release workflow rejects a non-Actions Pages source", async () => {
  const workflow = await readProjectFile(".github/workflows/public-release.yml");

  assert.match(workflow, /pages:\s+read/u);
  assert.match(workflow, /node scripts\/check-pages-source\.mjs/u);
  assert.match(workflow, /GITHUB_TOKEN:\s+\$\{\{ secrets\.GITHUB_TOKEN \}\}/u);
});

test("Pages CI gate checks both required workflows for the exact commit", async () => {
  const gate = await readProjectFile("scripts/check-ci-gate.mjs");

  assert.match(gate, /actions\/runs\?head_sha=/u);
  assert.match(gate, /CI Core,CI Browser/u);
  // Exact revision and terminal success are tested behaviorally in ci-gate-state.test.mjs.
  assert.match(gate, /inspectRequiredChecks\(runs,requiredWorkflows,targetSha\)/u);
  const workflow = await readProjectFile(".github/workflows/pages.yml");
  assert.match(workflow, /if:\s*\$\{\{ needs\.gate\.outputs\.ready == 'true' \}\}/u);
  assert.match(gate, /Required CI has not passed/u);
});


test('PR browser installation avoids recursive forced filesystem cleanup',async()=>{
 const {readFile}=await import('node:fs/promises');const workflow=await readFile(new URL('../../.github/workflows/ci-browser.yml',import.meta.url),'utf8');assert.doesNotMatch(workflow,/sudo rm -rf/);
});

test("public smoke requires deployed build and checks its revision before and after gameplay", async () => {
  const pages = await readProjectFile(".github/workflows/pages.yml");
  const smoke = await readProjectFile(".github/workflows/public-release.yml");
  const spec = await readProjectFile("tests/e2e/m7-public-release.spec.mjs");
  assert.match(pages, /git rev-parse HEAD > site\/release-revision\.txt/u);
  assert.match(smoke, /steps\.deployment\.outputs\.deployed/u);
  assert.match(smoke, /needs\.deployment\.outputs\.deployed == 'true'/u);
  assert.match(smoke, /EXPECTED_RELEASE_SHA:/u);
  assert.equal(spec.match(/await assertPublishedRevision\(request\);/gu)?.length, 2);
});

test("only the staged home carries one exact commit, checked at the public URL", async () => {
  const pages = await readProjectFile(".github/workflows/pages.yml");
  const spec = await readProjectFile("tests/e2e/m7-public-release.spec.mjs");
  assert.match(pages, /git rev-parse HEAD > site\/release-revision\.txt\s+node scripts\/release-revision\.mjs/u);
  assert.doesNotMatch(spec, /release-revision\.txt/u);
  assert.match(spec, /expect\.poll\(\(\) => publishedRevision\(request\),[\s\S]*?\.toBe\(expected\)/u);
  const { stampRelease, publishedRevision } = await import("../../scripts/release-revision.mjs");
  const source = await readProjectFile("index.html");
  const sha = "a1".repeat(20);
  const html = stampRelease(source, sha);
  const tag = '<meta name="release-revision" content="' + sha + '" />';
  assert.ok(html.includes(tag) && html.indexOf(tag) < html.indexOf("</head>"));
  assert.equal(html.replace("    " + tag + "\n", ""), source);
  assert.throws(() => stampRelease(html, sha));
  assert.throws(() => stampRelease(source.replace("<head>", ""), sha));
  for (const bad of [sha.slice(1), sha + "1", sha + "\n", sha.toUpperCase(), "g".repeat(40), [sha]]) {
    assert.throws(() => stampRelease(source, bad));
  }

  const home = "https://chameleonjp.com/hanabin/";
  async function probe(body, status = 200, url = home, type = "text/html; charset=UTF-8") {
    let disposed = 0;
    const result = await publishedRevision({ get: async (target, options) => {
      assert.equal(target, home);
      assert.equal(options.maxRedirects, 0);
      assert.equal(options.headers["Cache-Control"], "no-cache");
      return { status: () => status, url: () => url, headers: () => ({ "content-type": type }),
        text: async () => body, dispose: async () => { disposed++; } };
    } });
    assert.equal(disposed, 1);
    return result;
  }
  assert.equal(await probe(html), sha);
  assert.equal(await probe(html.replace("</head>", '<meta name="description" content="&#x1F389;"></head>')), sha);
  const stale = "b".repeat(40);
  assert.equal(await probe(stampRelease(source, stale)), stale);
  for (const status of [204, 301, 302, 307, 308, 404, 500]) assert.notEqual(await probe(html, status), sha);
  for (const url of ["https://example.test/hanabin/", home + "other"]) assert.notEqual(await probe(html, 200, url), sha);
  for (const type of ["", "text/plain", "text/htmlx"]) assert.notEqual(await probe(html, 200, home, type), sha);
  for (const bad of [source, source.replace("</body>", tag + "</body>"), html.replace(tag, tag + "\n" + tag),
    html.replace("</head>", tag.toUpperCase() + "</head>"), html.replace("</head>", tag.replace("-", "&#45;") + "</head>"),
    html.replace("</head>", '<meta data-x=">" name="release&#x2d;revision" content="' + stale + '"></head>'),
    html.replace(tag, "<!--" + tag + "-->"), html.replace("</html>", ""),
    html.replace(sha, sha + "0"), html.replace(sha, sha.slice(1)), html.replace("</head>", "")]) {
    assert.notEqual(await probe(bad), sha);
  }
});
