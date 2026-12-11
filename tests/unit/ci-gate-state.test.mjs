import assert from "node:assert/strict";
import test from "node:test";
import {inspectRequiredChecks} from "../../scripts/ci-gate-state.mjs";
const names=["CI Core","CI Browser"],sha="a".repeat(40);
const row=(name,status,conclusion,extra={})=>({name,head_sha:sha,head_branch:"main",event:"push",
  id:1,status,conclusion,updated_at:"2026-12-11T07:48:22Z",...extra});
const core=(status,conclusion,extra)=>row(names[0],status,conclusion,extra);
const browser=row(names[1],"completed","success");
test("one successful trigger cannot deploy while its peer is queued, missing or for another revision",()=>{
 for(const peer of [[],[core("queued",null)],[core("completed","success",{head_sha:"b".repeat(40)})],
   [core("completed","success",{event:"pull_request"})]]){
  assert.equal(inspectRequiredChecks([browser,...peer],names,sha).state,"waiting");
 }
});
test("both exact main push workflows must complete successfully",()=>{
 assert.equal(inspectRequiredChecks([browser,core("completed","success")],names,sha).state,"ready");
});
test("failure, cancellation and skipped latest attempts must not deploy",()=>{
 for(const bad of ["failure","cancelled","skipped"]){
  assert.equal(inspectRequiredChecks([browser,core("completed","success",{id:10}),core("completed",bad,{id:11})],names,sha).state,"failed");
 }
});
