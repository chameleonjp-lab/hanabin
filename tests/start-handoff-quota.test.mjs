import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makeStartHandoff} from '../src/game/start-handoff.mjs';

const host={location:{origin:'https://chameleonjp-lab.github.io'},navigator:{onLine:true}};
const id='12345678-1234-4123-8123-123456789abc';
const time=Date.parse('2026-12-06T14:59:59Z');
function fixture(){
  const local=new Map(), committed=new Map();
  let fail=true;
  const storage={
    get length(){return local.size},key:i=>[...local.keys()][i],getItem:k=>local.get(k)??null,
    setItem(k,v){if(fail)throw new DOMException('full','QuotaExceededError');local.set(k,v)},
    removeItem:k=>local.delete(k),
  };
  const backup={
    async put(k,v){committed.set(k,v)},
    async list(p){return [...committed].filter(([k])=>k.startsWith(p)).map(([key,raw])=>({key,raw}));},
    async removeIfEqual(k,v){if(committed.get(k)===v)committed.delete(k);},
  };
  return {storage,backup,local,committed,recover:()=>{fail=false}};
}
const success=(seen,ack=true)=>({recordPlayStart:Object.assign((slug,o)=>{seen.push({slug,...o});return ack},{batchOnlyProtocol:1})});
const open=(f,load)=>makeStartHandoff({slug:'hanabin',host,newId:()=>id,now:()=>time,enabled:true,load,...f});
test('quota and first import failure preserve the start in durable fallback until after close and collector acknowledgement',async()=>{
 const f=fixture(), seen=[];let imports=0;
 const first=open(f,()=>{imports++;throw Error('503')});
 await first.resume(); assert.equal(imports,0);
 first.recordStart(); await first.resume();
 assert.equal(imports,1); assert.equal(f.local.size,0); assert.equal(f.committed.size,1);
 const reopened=open(f,()=>success(seen,false));await reopened.resume();
 assert.equal(f.committed.size,1); assert.equal(seen.length,1);
 const later=open(f,()=>success(seen));await later.resume();await later.resume();
 assert.equal(f.committed.size,0);
 assert.deepEqual(seen,[{slug:'hanabin',id,startedAt:time,legacyOwned:true},{slug:'hanabin',id,startedAt:time,legacyOwned:true}]);
});
test('if both writes fail, the open tab holds one ID but does not claim durable storage',async()=>{
 const f=fixture(), seen=[];
 f.backup.put=async()=>{throw Error('unavailable')};
 const tab=open(f,()=>success(seen));
 assert.equal(tab.recordStart(),null); await tab.resume();
 assert.equal(f.local.size,0); assert.equal(f.committed.size,0); assert.equal(seen.length,0);
 f.recover(); await tab.resume(); await tab.resume();
 assert.deepEqual(seen,[{slug:'hanabin',id,startedAt:time,legacyOwned:true}]);
});
