import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makeStartHandoff} from '../src/game/start-handoff.mjs';
const time=Date.parse('2026-12-06T14:59:59Z');
const ID='12345678-1234-4123-8123-123456789abc';
const host={location:{origin:'https://chameleonjp-lab.github.io'},navigator:{onLine:true}};
class Storage extends Map {
  get length(){return this.size} key(index){return [...this.keys()][index] ?? null}
  getItem(k){return this.get(k) ?? null} setItem(k,v){this.set(k,v)} removeItem(k){this.delete(k)}
}
const mock = (handed, ack=true, protocol=1) => ({recordPlayStart:Object.assign((slug,opts)=>{handed.push({slug,...opts});return ack},{batchOnlyProtocol:protocol})});
for (const slug of ['hanabin']) {
  test(slug + ': first import fails, only empty/home recovery, original UUID and day',async()=>{
    const storage=new Storage(), handed=[];
    let imports=0;
    const make = load=>makeStartHandoff({slug,host,storage,newId:()=>ID,now:()=>time,load,enabled:true});
    const initial=make(()=>{imports++;throw Error('503')});
    await initial.resume(); assert.equal(imports,0);
    assert.equal(initial.recordStart(),ID); await initial.resume(); assert.equal(imports,1);
    assert.equal(storage.size,1);
    const restored=make(()=>{imports++;return mock(handed)});
    await restored.resume(); await restored.resume();
    assert.equal(imports,2); assert.equal(storage.size,0);
    assert.deepEqual(handed,[{slug,id:ID,startedAt:time,legacyOwned:true}]);
  });
}
test('default OFF, stale receiver and negative acknowledgements never lose the original',async()=>{
  const slug='hanabin', storage=new Storage(), handed=[];
  const make=(load,enabled)=>makeStartHandoff({slug,host,storage,newId:()=>ID,now:()=>time,load,enabled});
  const off=make(()=>{throw Error('unexpected import')},false);
  assert.equal(off.recordStart(),null); await off.resume(); assert.equal(storage.size,0);
  // Explicit old receiver without advertised stable-ID capability.
  const stale=make(()=>({recordPlayStart(){throw Error('stale receiver must not be called')}}),true);
  assert.equal(stale.recordStart(),ID); await stale.resume();
  assert.equal(storage.size,1); assert.equal(handed.length,0);
  await make(()=>mock(handed,false),true).resume();
  assert.equal(storage.size,1); assert.equal(handed.length,1);
  await make(()=>mock(handed,true),true).resume();
  assert.equal(storage.size,0); assert.deepEqual(handed[0],handed[1]);
});

test('the normal game never opens the staged queue by default',async()=>{
  const {createHanabinStartCapture} = await import('../src/game/start-capture.js');
  const capture = createHanabinStartCapture({host:{...host,get localStorage(){throw Error('staged queue accessed')}}});
  assert.equal(capture.enabled,false);
});

test('same-tab recovery uses a fresh module URL even after the retry suffix used to stop increasing', async () => {
  const slug='hanabin', storage=new Storage(), handed=[], seen=new Set();
  const client=makeStartHandoff({slug,host,storage,newId:()=>ID,now:()=>time,enabled:true,
    load(attempt) {
      if(seen.has(attempt)) throw Error('cached import failure');
      seen.add(attempt);
      if(seen.size <= 7) throw Error('temporary outage');
      return mock(handed);
    }
  });
  assert.equal(client.recordStart(),ID);
  for(let i=0;i<8;i++) await client.resume();
  assert.equal(seen.size,8);
  assert.equal(storage.size,0);
  await Promise.all([client.resume(),client.resume(),client.resume()]);
  assert.equal(seen.size,8,'a drained queue must not trigger extra imports');
  assert.deepEqual(handed,[{slug,id:ID,startedAt:time,legacyOwned:true}]);
});
