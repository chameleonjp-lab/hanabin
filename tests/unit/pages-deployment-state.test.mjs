import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyPagesDeployment } from "../../scripts/pages-deployment-state.mjs";

const names = ["Require Core and Browser CI", "Prepare static game files", "Deploy to GitHub Pages"];
const jobs = (results) => results.map((conclusion,i)=>({name:names[i],status:"completed",conclusion}));
test("public smoke only runs after a successful Pages deploy job",()=>{
  assert.equal(classifyPagesDeployment(jobs(["success","success","success"])),"deployed");
  assert.equal(classifyPagesDeployment(jobs(["success","skipped","skipped"])),"not-deployed");
  for(const bad of [[],jobs(["success","success","cancelled"]),jobs(["success","skipped","success"]),jobs(["success","success","failure"]),jobs(["success","success","neutral"]),[...jobs(["success","success","success"]),jobs(["success","success","success"])[2]]]){
    assert.equal(classifyPagesDeployment(bad),"invalid");
  }
});
