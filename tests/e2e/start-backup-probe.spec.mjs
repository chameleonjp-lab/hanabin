import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
const origin='https://chameleonjp-lab.github.io';
const initial=Date.parse('2026-12-11T14:59:59Z');
const id='10000000-0000-4000-8000-000000000071';
const legacy='chameleonjp-lab:pre-client-start:v1:hanabin:'+id;
const dbName='chameleonjp-lab:pre-client-start-backup:v1:hanabin';
test.use({serviceWorkers:'block'});
async function routeFixtures(context){
 const modules=new Map(await Promise.all(['start-handoff.mjs','start-backup.mjs'].map(async name=>['/'+name,await readFile(new URL('../../src/game/'+name,import.meta.url),'utf8')])));
 const unexpected=[];
 await context.route('**/*',r=>{
  const u=new URL(r.request().url());
  if(u.origin===origin&&modules.has(u.pathname))return r.fulfill({contentType:'text/javascript',body:modules.get(u.pathname)});
  if(u.origin===origin&&u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html>'});
  if(u.origin===origin&&u.pathname==='/favicon.ico')return r.fulfill({status:204});
  unexpected.push(u.href);return r.abort();
 });
 return unexpected;
}
test('cold IndexedDB denial does not lose the original start or treat another route as absent',async({context,page})=>{
 const unexpected=await routeFixtures(context);
 await page.goto(origin);
 await page.evaluate(async({legacy,id,initial})=>{
  const {createStartBackup}=await import('/start-backup.mjs');
  const row=JSON.stringify({id,slug:'hanabin',startedAt:initial});
  await createStartBackup(window,'hanabin').put(legacy,row);
 },{legacy,id,initial});
 await page.reload();
 const result=await page.evaluate(async({legacy,id,initial})=>{
  const {createStartBackup}=await import('/start-backup.mjs');
  const {makeStartHandoff}=await import('/start-handoff.mjs');
  window.hanaTime=initial+1000;
  window.hanaBlocked=true;
  window.hanaTimers=[];window.hanaCalls=[];window.hanaImports=0;
  const host={location,navigator,IDBKeyRange,get indexedDB(){
    if(hanaBlocked)throw new DOMException('fixture denies factory','SecurityError');
    return window.indexedDB;
  },setTimeout(fn,delay){window.hanaWake=fn;hanaTimers.push(delay);return hanaTimers.length;},clearTimeout(){}};
  window.hanaClient=makeStartHandoff({slug:'hanabin',host,storage:localStorage,backup:createStartBackup(host,'hanabin'),enabled:true,retryPending:true,now:()=>hanaTime,newId:()=>id,
    load:async()=>{hanaImports++;return {recordPlayStart:Object.assign(()=>false,{batchOnlyProtocol:1,durable:async(slug,row)=>{hanaCalls.push({slug,...row});return true;}})}}
  });
  await hanaClient.resume();
  return {calls:hanaCalls,imports:hanaImports,timers:hanaTimers};
 },{legacy,id,initial});
 expect(result).toEqual({calls:[],imports:0,timers:[15000]});
 await page.evaluate(async()=>{
  window.hanaTime+=14999;await hanaClient.resume();
  if(hanaImports!==0||hanaTimers.length!==1)throw Error('early lifecycle moved the timer or called the receiver');
  window.hanaBlocked=false;window.hanaTime++;
  window.hanaWake();await hanaClient.resume();
 });
 expect(await page.evaluate(()=>hanaCalls)).toEqual([{slug:'hanabin',id,startedAt:initial,legacyOwned:true}]);
 expect(await page.evaluate(async key=>(await (await import('/start-backup.mjs')).createStartBackup(window,'hanabin').list(key)).length,legacy)).toBe(0);
 expect(unexpected).toEqual([]);
});

test('opening a game without pending starts does not create an empty backup',async({context,page})=>{
 const unexpected=await routeFixtures(context);
 await page.goto(origin);
 expect(await page.evaluate(async dbName=>{
  const {createStartBackup}=await import('/start-backup.mjs');
  const {makeStartHandoff}=await import('/start-handoff.mjs');
  let loads=0;
  const client=makeStartHandoff({slug:'hanabin',host:window,storage:localStorage,backup:createStartBackup(window,'hanabin'),enabled:true,retryPending:true,
    now:Date.now,newId:()=>crypto.randomUUID(),load:async()=>{loads++;throw Error('unexpected load');}
  });
  await client.resume();
  client.dispose();
  const exists=typeof indexedDB.databases==='function'?(await indexedDB.databases()).some(db=>db.name===dbName):await new Promise((resolve,reject)=>{
   const req=indexedDB.open(dbName,1);let absent=false;
   req.onupgradeneeded=()=>{absent=true;req.transaction.abort();};
   req.onerror=()=>absent?resolve(false):reject(req.error);
   req.onsuccess=()=>{req.result.close();resolve(true);};
  });
  return {loads,exists};
 },dbName)).toEqual({loads:0,exists:false});
 expect(unexpected).toEqual([]);
});
