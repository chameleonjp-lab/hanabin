import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
const root = fileURLToPath(new URL('../..', import.meta.url));
const origin = 'https://chameleonjp-lab.github.io';
const prefix = '/hanabin/';
const shared = '/chameleonjp_lab/play-start.js';
const types = {'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json'};
const dbPrefix = 'chameleonjp-lab:pre-client-start:v1:hanabin:';

test.use({serviceWorkers:'block'});
for (const reopen of [true,false]) test(`actual game recovers the original legacy start ${reopen?'after reopening':'in the same tab'}`, async ({context,page}) => {
  let available = false, attempts = 0;
  const calls=[];
  await context.routeWebSocket('**/*', ws=>ws.close());
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || route.request().method() !== 'GET') return route.abort();
    if (url.pathname === shared) {
      attempts++;
      if (!available) return route.abort();
      return route.fulfill({ contentType:'text/javascript', body:`
        export const recordPlayStart=Object.assign(()=>{throw Error('expected durable');},{
          batchOnlyProtocol:1,durable:async(slug,row)=>{await globalThis.receiveLegacy({slug,...row});return true}
        });
      ` });
    }
    if (!url.pathname.startsWith(prefix)) return route.abort();
    const name = url.pathname.slice(prefix.length) || 'index.html';
    if (!/^[A-Za-z0-9_./-]+$/.test(name) || name.split('/').includes('..')) return route.abort();
    try { return await route.fulfill({body:await readFile(resolve(root,name)),contentType:types[extname(name)]}); }
    catch { return route.fulfill({status:404}); }
  });
  await context.exposeFunction('receiveLegacy', r=>calls.push(r));
  await context.addInitScript(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key,value) {
      if (key.startsWith('chameleonjp-lab:pre-client-start:')) throw new DOMException('denied','QuotaExceededError');
      return write.call(this,key,value);
    };
  });
  const rows = target => target.evaluate(async key => {
    const {createStartBackup} = await import('/hanabin/src/game/start-backup.mjs');
    return createStartBackup(window,'hanabin').list(key);
  }, dbPrefix);
  await page.clock.install({time:Date.parse('2026-12-10T14:59:45Z')});
  await page.goto(origin+prefix);
  await expect(page.locator('#app')).toHaveAttribute('data-state','home');
  expect(attempts).toBe(0);
  await page.locator('#start-button').click();
  await expect(page.locator('#app')).toHaveAttribute('data-state','practice');
  expect(attempts).toBe(0);
  await page.locator('#practice-skip').click();
  await expect(page.locator('#app')).toHaveAttribute('data-state','countdown');
  expect(attempts).toBe(0);
  await page.clock.runFor(3900);
  await expect(page.locator('#app')).toHaveAttribute('data-phase','playing');
  await expect.poll(()=>attempts).toBe(1);
  await expect.poll(async ()=>(await rows(page)).length,{timeout:2500}).toBe(1);
  const [stored]=await rows(page);
  const {id,startedAt}=JSON.parse(stored.raw);
  expect(new Date(startedAt+9*3600_000).toISOString().slice(0,10)).toBe('2026-12-10');
  if (!reopen) {
    available=true;
    await page.clock.fastForward(12000);
    expect(attempts).toBe(1);
    await page.clock.fastForward(5000);
    await expect.poll(()=>calls.length,{timeout:2500}).toBe(1);
    expect(attempts).toBe(2);
    expect(calls).toEqual([{slug:'hanabin',id,startedAt,legacyOwned:true}]);
    await expect.poll(async ()=>(await rows(page)).length).toBe(0);
    await page.clock.fastForward(34000);
    expect(calls).toHaveLength(1);
    expect(attempts).toBe(2);
    return;
  }
  await page.close();
  available=true;
  const restored=await context.newPage();
  await restored.goto(origin+prefix);
  await expect(restored.locator('#app')).toHaveAttribute('data-state','home');
  await expect.poll(()=>calls.length).toBe(1);
  expect(calls).toEqual([{slug:'hanabin',id,startedAt,legacyOwned:true}]);
  await expect.poll(async ()=>(await rows(restored)).length).toBe(0);
  await restored.reload();
  await expect(restored.locator('#app')).toHaveAttribute('data-state','home');
  expect(calls).toHaveLength(1);
});
