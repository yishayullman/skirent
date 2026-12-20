import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createOrderPush } from '../server/order-push.mjs';
import { createOrdersHandler } from '../api/orders.js';

// All account, payment, push and order data in this fixture are inert.
const origin = 'https://ski.surfrent-il.com';
const testEnv = {
  VERCEL_ENV: 'production', SKIRENT_ORDER_PUSH: '1',
  ADMIN_PASSWORD: 'local-test-only',
  SKIRENT_PUSH_BIN_ID: 'a'.repeat(24), SKIRENT_PUSH_BIN_KEY: 'local-not-used',
  SKIRENT_VAPID_PUBLIC: 'A'.repeat(87), SKIRENT_VAPID_PRIVATE: 'B'.repeat(43),
};
const mockSubscription = {
  endpoint: 'https://web.push.apple.com/local-device-fixture',
  keys: { p256dh: 'C'.repeat(87), auth: 'D'.repeat(22) },
};
const auth = { 'x-admin-password': testEnv.ADMIN_PASSWORD, origin, 'content-type': 'application/json' };
const res = () => ({ headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(n) { this.code = n; return this; }, json(x) { this.body = x; return this; } });
const req = (method, body, headers=auth) => ({ method, body, headers });
function makeHarness(overrides={}) {
  const events=[], tasks=[], sends=[];
  let sub = null;
  const fetcher = async (url, options) => {
    assert.match(url, /^https:\/\/api\.jsonbin\.io\/v3\/b\/a{24}(\/latest)?$/);
    assert.equal(options.headers['X-Access-Key'], 'local-not-used');
    if (options.method === 'PUT') {
      const body = JSON.parse(options.body);
      assert.deepEqual(Object.keys(body), ['subscription']);
      sub = body.subscription;
    }
    events.push(options.method || 'GET');
    return new Response(JSON.stringify({ record: { subscription: sub } }), { status: 200 });
  };
  const sender = async (to, payload, options) => { sends.push({ to, payload: JSON.parse(payload), options }); };
  const push = createOrderPush({ env: testEnv, fetcher, sender, defer: p=>tasks.push(p), log: { warn: x=>events.push(x) }, ...overrides });
  return { push, events, tasks, sends };
}

test('owner enrolls one compatible device; actual test alert and removal target that device', async () => {
  const h = makeHarness();
  const run = async (method, body, headers=auth) => { const out=res(); await h.push.setup(req(method,body,headers),out); return out; };
  assert.equal((await run('GET', null, {})).code,401);
  assert.equal((await run('GET')).body.publicKey,testEnv.SKIRENT_VAPID_PUBLIC);
  assert.equal((await run('POST',{action:'enroll',subscription:mockSubscription})).code,200);
  assert.deepEqual((await run('POST',{action:'status',endpoint:mockSubscription.endpoint})).body,{enrolledHere:true});
  assert.equal((await run('POST',{action:'test',endpoint:mockSubscription.endpoint})).code,200);
  assert.deepEqual(h.sends[0].payload,{topic:'order-registered',test:true,tag:'skirent-test'});
  assert.equal((await run('POST',{action:'disable',endpoint:mockSubscription.endpoint})).code,200);
  assert.deepEqual((await run('POST',{action:'status',endpoint:mockSubscription.endpoint})).body,{enrolledHere:false});
  h.push.afterSavedOrder('SK-ABCDE'); await Promise.all(h.tasks);
  assert.equal(h.sends.length,1);
});

test('disabled or preview environments do not enroll, access storage, or send', async () => {
  for (const env of [{...testEnv, VERCEL_ENV:'preview'}, {...testEnv, SKIRENT_ORDER_PUSH:'0'}]) {
    const h=makeHarness({env});
    const out=res(); await h.push.setup(req('GET'),out);
    assert.equal(out.code,404);
    h.push.afterSavedOrder('SK-ABCDE');
    assert.deepEqual(h.events,[]);
    assert.deepEqual(h.tasks,[]);
  }
});

test('saved checkout fans out to one private alert and notification rendering, not a later paid status or failed save', async () => {
  const h = makeHarness();
  let out = res(); await h.push.setup(req('POST',{action:'enroll',subscription: mockSubscription}),out);
  assert.equal(out.code,200);
  const oldEnv = { ...process.env }, oldFetch = globalThis.fetch;
  const events=[]; let orders=[], writeFailed=false;
  try {
    Object.assign(process.env,{JSONBIN_ORDERS_ID:'local-orders',JSONBIN_ORDERS_KEY:'local-order-key',JSONBIN_ID:'local-blocks',JSONBIN_KEY:'local-only',ADMIN_PASSWORD:testEnv.ADMIN_PASSWORD});
    globalThis.fetch = async (url, options) => {
      if (url === 'https://api.jsonbin.io/v3/b/local-blocks/latest') return new Response(JSON.stringify({record:{blocks:[]}}),{status:200});
      if (url === 'https://api.jsonbin.io/v3/b/local-orders/latest') return new Response(JSON.stringify({record:{orders}}),{status:200});
      if (url === 'https://api.jsonbin.io/v3/b/local-orders' && options.method==='PUT') {
        if (writeFailed) return new Response('fixture rejected',{status:500});
        orders = JSON.parse(options.body).orders; events.push('persisted');
        return new Response('{}',{status:200});
      }
      throw new Error('Unexpected fixture URL');
    };
    const create = createOrdersHandler(id => { assert.equal(events.at(-1),'persisted'); events.push('alert queued'); h.push.afterSavedOrder(id); });
    const order={customerName:'Synthetic local customer',startDate:'2099-01-10',endDate:'2099-01-15',method:'bit',items:[{id:'coat-men-1',name:'Synthetic jacket',size:'L',qty:1}]};
    out=res(); await create(req('POST',{action:'create_order',order},{}),out);
    assert.equal(out.code,200); assert.equal(orders[0].status,'pending');
    const id=out.body.orderId;
    assert.deepEqual(events,['persisted','alert queued']);
    await Promise.all(h.tasks);
    assert.equal(h.sends.length,1);
    assert.deepEqual(h.sends[0].payload,{topic:'order-registered',tag:`skirent-${id}`});
    // Feed the same delivered payload to the production service worker listener.
    const actions={},shown=[],clicks=[];
    const self={addEventListener:(name,handler)=>{actions[name]=handler;},registration:{showNotification:(title,options)=>{shown.push({title,options});return Promise.resolve();}},clients:{matchAll:async()=>[],openWindow:async x=>clicks.push(x)},location:{origin}};
    vm.runInNewContext(await readFile(new URL('../sw.js',import.meta.url),'utf8'),{self,URL});
    let promise;
    actions.push({data:{json:()=>h.sends[0].payload},waitUntil:p=>{promise=p;}});
    await promise;
    assert.equal(shown[0].title,'סקירנט'); assert.equal(shown[0].options.body,'נרשמה הזמנה חדשה באתר.');
    assert.equal(shown[0].options.tag,`skirent-${id}`);
    actions.notificationclick({notification:{data:shown[0].options.data,close(){}},waitUntil:p=>{promise=p;}});
    await promise; assert.deepEqual(clicks,['/']);
    out=res(); await create(req('PUT',{action:'set_status',orderId:id,status:'paid'}),out); assert.equal(out.code,200);
    assert.equal(h.sends.length,1);
    writeFailed=true;
    out=res(); await create(req('POST',{action:'create_order',order},{}),out); assert.equal(out.code,502);
    assert.equal(h.tasks.length,1);
    writeFailed=false;
    out=res(); const simulatedPushFailure=createOrdersHandler(()=>{throw new Error('offline fixture');});
    await simulatedPushFailure(req('POST',{action:'create_order',order},{}),out);
    assert.equal(out.code,200); assert.equal(orders.length,2);
  } finally {
    globalThis.fetch=oldFetch;
    for (const k of Object.keys(process.env)) if (!(k in oldEnv)) delete process.env[k];
    Object.assign(process.env,oldEnv);
  }
});

test('push rejection is contained and display does not depend on accepting old order alerts', async () => {
  const h=makeHarness({sender:async()=>{throw new Error('offline fixture');}});
  const out=res(); await h.push.setup(req('POST',{action:'enroll',subscription:mockSubscription}),out);
  h.push.afterSavedOrder('SK-ABCDE'); await Promise.all(h.tasks);
  assert.ok(h.events.includes('skirent_order_push_not_accepted'));
});
