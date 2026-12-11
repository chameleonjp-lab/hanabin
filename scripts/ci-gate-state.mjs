export function inspectRequiredChecks(runs, names, sha) {
  const checks=names.map(workflow=>{
    const run=runs.filter(r=>r.name===workflow&&r.head_sha===sha&&r.head_branch==="main"&&r.event==="push")
      .sort((a,b)=>(Date.parse(b.updated_at??b.created_at??"")||0)-(Date.parse(a.updated_at??a.created_at??"")||0)
        ||(b.id??0)-(a.id??0))[0];
    return {workflow,runId:run?.id??null,status:run?.status??"missing",
      conclusion:run?.conclusion??"missing",ok:run?.status==="completed"&&run.conclusion==="success"};
  });
  const state=checks.some(c=>c.status==="completed"&&!c.ok)?"failed":checks.every(c=>c.ok)?"ready":"waiting";
  return {checks,state};
}
