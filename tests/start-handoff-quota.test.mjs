import {createHanabinStartCapture} from '../src/game/start-capture.js';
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

for (const delayAt of ['empty snapshot', 'module import', 'second snapshot']) {
  test('new starts do not miss handoff during ' + delayAt, async () => {
    const latch = () => {
      let open;
      const promise = new Promise(resolve => { open = resolve; });
      return { promise, open };
    };
    const paused = latch(), entered = latch();
    const rows = new Map(), seen = [];
    const storage = {
      get length() { return rows.size; },
      key(index) { return [...rows.keys()][index]; },
      getItem(key) { return rows.get(key) ?? null; },
      setItem(key, raw) { rows.set(key, raw); },
      removeItem(key) { rows.delete(key); },
    };
    const ids = Array.from({length: 3}, (_, i) => '11111111-1111-4111-8111-00000000000' + (i + 1));
    let issued = 0, reads = 0;
    const backup = {
      async put() { throw Error('unexpected backup write'); },
      async removeIfEqual() {},
      async list() {
        reads++;
        if ((delayAt === 'empty snapshot' && reads === 1) || (delayAt === 'second snapshot' && reads === 2)) {
          entered.open(); await paused.promise;
        }
        return [];
      },
    };
    const ready = {recordPlayStart: Object.assign((slug, opts) => {
      seen.push(opts.id);
      if (delayAt === 'second snapshot' && seen.length === 1) client.recordStart();
      return true;
    }, { batchOnlyProtocol: 1 })};
    const client = makeStartHandoff({
      slug: 'wake_fixture', host, storage, backup, enabled:true,
      newId: () => ids[issued++], now: () => time,
      load: async () => { if (delayAt === 'module import') { entered.open(); await paused.promise; } return ready; },
    });
    let done;
    if (delayAt === 'empty snapshot') done = client.resume();
    else { client.recordStart(); done = client.resume(); }
    await entered.promise;
    client.recordStart();
    paused.open();
    await done; // No fresh lifecycle event or explicit resume.
    const expected = delayAt === 'empty snapshot' ? 1 : delayAt === 'module import' ? 2 : 3;
    assert.deepEqual(seen, ids.slice(0, expected));
    assert.equal(rows.size, 0);
  });
}


test('storage getter failure does not switch off staged capture or mint a second ID',()=>{
 const host=new EventTarget();
 Object.assign(host,{
  location:{origin:'https://chameleonjp-lab.github.io'},
  navigator:{onLine:false},CustomEvent,crypto:{randomUUID:()=>id},
 });
 Object.defineProperty(host,'localStorage',{get(){throw new DOMException('blocked','SecurityError');}});
 const capture=createHanabinStartCapture({host:host,enabled:true});
 let warnings=0;
 host.addEventListener('lab-play-count-warning',()=>{warnings++;});
 assert.equal(capture.enabled,true);
 capture.recordStart();
 assert.equal(warnings,1);
 capture.dispose();
});

test('async collector commit clears the game backup only after true acknowledgement',async()=>{
 const f=fixture(), seen=[];
 let release, entered;
 const untilCommit=new Promise(resolve=>{release=resolve;});
 const started=new Promise(resolve=>{entered=resolve;});
 const fn=Object.assign(()=>false,{batchOnlyProtocol:1,durable:async (slug,o)=>{
   seen.push({slug,...o});entered();return untilCommit;
 }});
 const client=open(f,()=>({recordPlayStart:fn}));
 client.recordStart();
 const pending=client.resume();
 await started;
 assert.equal(f.committed.size,1);
 release(false);
 await pending;
 assert.equal(f.committed.size,1);
 fn.durable=async (slug,o)=>{seen.push({slug,...o});return true;};
 await client.resume();
 assert.equal(f.committed.size,0);
 assert.deepEqual(seen,[{slug:'hanabin',id,startedAt:time,legacyOwned:true},
   {slug:'hanabin',id,startedAt:time,legacyOwned:true}]);
});
