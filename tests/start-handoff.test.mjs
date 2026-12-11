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

const legacyKey = id => 'chameleonjp-lab:pre-client-start:v1:hanabin:' + id;
const batchKey = id => 'chameleonjp-lab:pre-client-start:v2:hanabin:' + id;
const ID2='12345678-1234-4123-8123-123456789abd';
const ID3='12345678-1234-4123-8123-123456789abe';
const batchRow = (id, mode) => JSON.stringify({id,slug:'hanabin',startedAt:time,...(mode ? {mode} : {})});
function durableCollector(handed, acknowledge) {
  const recordPlayStart = () => assert.fail('durable receiver required');
  recordPlayStart.batchOnlyProtocol = 1;
  recordPlayStart.durable = async (slug, request) => {handed.push({slug,...request}); return acknowledge;};
  return {recordPlayStart};
}

test('existing legacy and new batch receipts stay on their original route during rollback', async () => {
  const storage=new Storage(), handed=[];
  storage.setItem(legacyKey(ID),batchRow(ID));
  const parts={slug:'hanabin',storage,host,newId:()=>ID2,now:()=>time+1000,enabled:true};
  const newTab=makeStartHandoff({...parts,batchMode:'default',load:()=>durableCollector(handed,false)});
  assert.equal(newTab.recordStart(),ID2);
  await newTab.resume();
  assert.equal(storage.size,2);
  const expected=[
    {slug:'hanabin',id:ID,startedAt:time,legacyOwned:true},
    {slug:'hanabin',id:ID2,startedAt:time+1000,mode:'default',requireBatch:true},
  ];
  assert.deepEqual(handed,expected);
  handed.length=0;
  await makeStartHandoff({...parts,load:()=>durableCollector(handed,true)}).resume();
  assert.deepEqual(handed,expected);
  assert.equal(storage.size,0);
});

test('contradictory routes for one ID stay parked while a later receipt is recovered', async () => {
  const storage=new Storage(), handed=[];
  storage.setItem(legacyKey(ID),batchRow(ID));
  storage.setItem(batchKey(ID3),batchRow(ID3,'default'));
  const backup={
    async list(prefix){return prefix===batchKey('') ? [{key:batchKey(ID),raw:batchRow(ID,'default')}] : [];},
  };
  const client=makeStartHandoff({slug:'hanabin',storage,host,backup,newId:()=>ID2,now:()=>time,enabled:true,
    load:()=>durableCollector(handed,true)});
  await client.resume();
  assert.deepEqual(handed,[{slug:'hanabin',id:ID3,startedAt:time,mode:'default',requireBatch:true}]);
  assert.equal(storage.getItem(legacyKey(ID)),batchRow(ID));
  assert.equal(storage.size,1);
});

test('a receiver without durable batch support cannot claim a staged batch record', async () => {
  const storage=new Storage(), handed=[];
  storage.setItem(batchKey(ID),batchRow(ID,'default'));
  const client=makeStartHandoff({slug:'hanabin',storage,host,newId:()=>ID2,now:()=>time,enabled:true,load:()=>mock(handed)});
  await client.resume();
  assert.deepEqual(handed,[]);
  assert.equal(storage.size,1);
});

test('an existing receipt on the other route prevents a second local write for the same ID', async () => {
  const storage=new Storage(), handed=[];
  storage.setItem(legacyKey(ID),batchRow(ID));
  const client=makeStartHandoff({slug:'hanabin',storage,host,newId:()=>ID,now:()=>time+1000,
    enabled:true,batchMode:'default',load:()=>durableCollector(handed,false)});
  assert.equal(client.recordStart(),null);
  assert.equal(storage.getItem(batchKey(ID)),null);
  await client.resume();
  assert.deepEqual(handed,[{slug:'hanabin',id:ID,startedAt:time,legacyOwned:true}]);
});

test('backup-only legacy receipt blocks a duplicate batch route while the legacy ID drains', async () => {
  const storage=new Storage(), handed=[];
  const backed=new Map([[legacyKey(ID),batchRow(ID)]]);
  const backup={
    reserve:async (key,other,raw)=>{
      if (backed.has(other)) {backed.set('collision:'+key,raw);return false;}
      backed.set(key,raw);return true;
    },
    list:async p=>[...backed].filter(([k])=>k.startsWith(p)).map(([key,raw])=>({key,raw})),
    removeIfEqual:async (key,raw)=>{if(backed.get(key)===raw)backed.delete(key);},
  };
  const client=makeStartHandoff({slug:'hanabin',storage,host,backup,newId:()=>ID,now:()=>time+1000,
    enabled:true,batchMode:'default',load:()=>durableCollector(handed,true)});
  assert.equal(client.recordStart(),null);
  await client.resume();
  assert.deepEqual(handed,[{slug:'hanabin',id:ID,startedAt:time,legacyOwned:true}]);
  assert.equal(backed.has(batchKey(ID)),false);
  assert.equal(backed.has('collision:'+batchKey(ID)),true);
  assert.equal(storage.size,0);
});

test('unavailable reservation is retried after reopen with original mode, id and time', async () => {
  const storage=new Storage(), handed=[], backed=new Map();
  let available=false;
  const backup={
    reserve:async (key,other,raw)=>{
      if(!available) throw Error('temporarily unavailable');
      assert.equal(backed.has(other),false);
      backed.set(key,raw);return true;
    },
    list:async p=>[...backed].filter(([k])=>k.startsWith(p)).map(([key,raw])=>({key,raw})),
    removeIfEqual:async (key,raw)=>{if(backed.get(key)===raw)backed.delete(key);},
  };
  const common={slug:'hanabin',storage,host,backup,newId:()=>ID,now:()=>time,enabled:true,
    load:()=>durableCollector(handed,true)};
  const first=makeStartHandoff({...common,batchMode:'default'});
  assert.equal(first.recordStart(),null);await first.resume();
  assert.deepEqual(handed,[]);assert.equal(storage.size,1);assert.equal(storage.getItem(batchKey(ID)),null);
  available=true;
  const reopen=makeStartHandoff({...common,now:()=>time+2000});
  await reopen.resume();await reopen.resume();
  assert.deepEqual(handed,[{slug:'hanabin',id:ID,startedAt:time,mode:'default',requireBatch:true}]);
  assert.equal(storage.size,0);assert.equal(backed.size,0);
});

async function verifyConcurrentRecovery() {
 const slug = "hanabin", startedAt = 1796828399000, id = '33333333-3333-4333-8333-333333333333';
 const key='chameleonjp-lab:pre-client-start:v1:'+slug+':'+id;
 for(const changed of [false,true]){
  const data=new Map([[key,JSON.stringify({id,slug,startedAt})]]),seen=[],checks=[];
  const backup={
   async list(prefix){return [...data].filter(([k])=>k.startsWith(prefix)).map(([key,raw])=>({key,raw}));},
   async removeIfEqual(key,raw){if(data.get(key)===raw)data.delete(key);},
  };
  const denied={get length(){throw Error('fixture denies LocalStorage');},getItem(){throw Error('fixture denies LocalStorage');}};
  const host={location:{origin:'https://chameleonjp-lab.github.io'},navigator:{onLine:true,locks:{
   async request(key,options,run){checks.push(key);return run({name:key});},
  }}};
  let release,atImport;
  const gate=new Promise(resolve=>{release=resolve;});
  const entered=new Promise(resolve=>{atImport=resolve;});
  const sender=who=>({recordPlayStart:Object.assign(()=>false,{batchOnlyProtocol:1,durable:async(slug,record)=>{
    seen.push({who,slug,...record});return true;
  }})});
  const create=load=>makeStartHandoff({slug,host,now:()=>startedAt,storage:denied,backup,enabled:true,legacyOnly:true,load});
  const later=create(async()=>{atImport();await gate;return sender('later');});
  const wait=later.resume();await entered;
  try{
   await create(()=>sender('first')).resume();
   assert.equal(data.has(key),false);
   if(changed)data.set(key,JSON.stringify({id,slug,startedAt:startedAt+1000}));
  }finally{release();}
  await wait;
  assert.deepEqual(checks,[key,key]);
  assert.deepEqual(seen,[{who:'first',slug,id,startedAt,legacyOwned:true}]);
  assert.equal(data.has(key),changed);
  if(changed)assert.equal(JSON.parse(data.get(key)).startedAt,startedAt+1000);
 }
}

test('a stale tab cannot reissue an already acknowledged legacy start',verifyConcurrentRecovery);
