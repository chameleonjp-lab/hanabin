const names = ["Require Core and Browser CI", "Prepare static game files", "Deploy to GitHub Pages"];

export function classifyPagesDeployment(jobs) {
  if (!Array.isArray(jobs)) return "invalid";
  const selected = names.map(name => jobs.filter(job => job?.name === name));
  if (!selected.every(group => group.length === 1 && group[0].status === "completed")) return "invalid";
  const [gate, build, deploy] = selected.map(([job]) => job.conclusion);
  if (gate === "success" && build === "skipped" && deploy === "skipped") return "not-deployed";
  if (gate === "success" && build === "success" && deploy === "success") return "deployed";
  return "invalid";
}
