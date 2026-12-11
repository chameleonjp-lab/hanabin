import { appendFile } from "node:fs/promises";
import { inspectRequiredChecks } from "./ci-gate-state.mjs";
const repository = process.env.GITHUB_REPOSITORY?.trim();
const token = process.env.GITHUB_TOKEN?.trim();
const targetSha = process.env.TARGET_SHA?.trim();
const requiredWorkflows = (process.env.REQUIRED_WORKFLOWS ?? "CI Core,CI Browser")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);

if (!repository || !targetSha || !requiredWorkflows.length) {
  throw new Error("GITHUB_REPOSITORY, TARGET_SHA, and REQUIRED_WORKFLOWS are required");
}

const headers = {
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": "hanabin-pages-ci-gate",
};
if (token) headers.Authorization = `Bearer ${token}`;

const response = await fetch(
  `https://api.github.com/repos/${repository}/actions/runs?head_sha=${encodeURIComponent(targetSha)}&per_page=100`,
  { headers },
);
if (!response.ok) {
  throw new Error(`GitHub Actions API returned ${response.status} for ${repository}@${targetSha}`);
}

const payload = await response.json();
const runs = Array.isArray(payload.workflow_runs) ? payload.workflow_runs : [];
const {checks,state}=inspectRequiredChecks(runs,requiredWorkflows,targetSha);
console.log(JSON.stringify({repository,targetSha,checks,state},null,2));
if(state==="failed"||(state==="waiting"&&process.env.GITHUB_EVENT_NAME!=="workflow_run")){
  throw new Error(`Required CI has not passed for ${targetSha}`);
}
if(state==="waiting")console.log("The other required workflow has not finished; no build or deployment.");
if(process.env.GITHUB_OUTPUT)await appendFile(process.env.GITHUB_OUTPUT,`ready=${state==="ready"}\n`);
