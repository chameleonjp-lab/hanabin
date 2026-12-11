import { appendFile } from "node:fs/promises";
import { classifyPagesDeployment } from "./pages-deployment-state.mjs";

const { GITHUB_EVENT_NAME, GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_OUTPUT, DEPLOY_RUN_ID, DEPLOY_RUN_ATTEMPT } = process.env;
if (!GITHUB_OUTPUT) throw new Error("GITHUB_OUTPUT is required");

if (GITHUB_EVENT_NAME === "workflow_dispatch") {
  await appendFile(GITHUB_OUTPUT, "deployed=true\n");
} else {
  if (!/^\d+$/.test(DEPLOY_RUN_ID ?? "") || !/^\d+$/.test(DEPLOY_RUN_ATTEMPT ?? "") || !GITHUB_REPOSITORY || !GITHUB_TOKEN) {
    throw new Error("Exact triggering workflow run attempt and credentials are required");
  }
  const response = await fetch(`https://api.github.com/repos/${GITHUB_REPOSITORY}/actions/runs/${DEPLOY_RUN_ID}/attempts/${DEPLOY_RUN_ATTEMPT}/jobs?per_page=100`, {
    redirect: "error",
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      Authorization: `Bearer ${GITHUB_TOKEN}`,
    },
  });
  if (!response.ok) throw new Error(`Deployment job lookup failed: HTTP ${response.status}`);
  const { jobs } = await response.json();
  const state = classifyPagesDeployment(jobs);
  if (state === "invalid") throw new Error("Triggering run does not prove a valid deployment outcome");
  console.log(`Deployment attempt: ${state}`);
  await appendFile(GITHUB_OUTPUT, `deployed=${state === "deployed"}\n`);
}
