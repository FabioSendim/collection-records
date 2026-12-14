const { test } = require('node:test');
const assert = require('node:assert/strict');
const auth = require('../netlify/lib/owner-auth.js');
const owner = 'e585fe35-5450-4588-b33a-0098fbf93415';

test('all helper endpoints reject missing credentials before doing work', async t => {
  t.mock.method(global, 'fetch', async () => { throw new Error('Unexpected upstream call'); });
  t.mock.method(console, 'error', () => {});
  const event = { httpMethod: 'POST', headers: {}, body: '{"artist":"Mock","title":"Album"}' };
  assert.equal((await require('../netlify/functions/summary.js').handler(event)).statusCode, 401);
  assert.equal((await require('../netlify/functions/discogs.js').handler({ ...event, httpMethod: 'GET' })).statusCode, 401);
  const { default: discovery } = await import('../netlify/functions/discovery.mjs');
  assert.equal((await discovery(new Request('https://crate.test/.netlify/functions/discovery'))).status, 401);
  const { default: jobs } = await import('../netlify/lib/discovery-jobs.mjs');
  t.mock.method(jobs, 'run', async () => { throw new Error('Unexpected job'); });
  const { default: worker } = await import('../netlify/functions/discovery-background.mjs');
  await worker(new Request('https://crate.test/.netlify/functions/discovery-background', { method: 'POST', body: '{}' }));
  assert.equal(jobs.run.mock.callCount(), 0);
  assert.equal(global.fetch.mock.callCount(), 0);
});

test('owner authentication verifies the token and fails closed on invalid or unavailable responses', async t => {
  t.mock.method(console, 'error', () => {});
  for (const [response, expected] of [
    [Response.json({ id: owner }), null],
    [Response.json({ id: 'other' }), 403],
    [Response.json({}, { status: 401 }), 401],
    [Response.json({}, { status: 500 }), 503],
    [Response.json({}), 503]
  ]) {
    t.mock.method(global, 'fetch', async (url, options) => {
      assert.equal(new URL(url).pathname, '/auth/v1/user');
      assert.equal(options.headers.Authorization, 'Bearer test-owner');
      assert.ok(options.signal);
      return response;
    });
    const result = await auth.authorizeOwner({ authorization: 'Bearer test-owner' });
    assert.equal(result && result.status, expected);
    t.mock.restoreAll();
    t.mock.method(console, 'error', () => {});
  }
});

test('authenticated Discogs requests preserve owner authorization and proxy response', async t => {
  const requests = [];
  t.mock.method(global, 'fetch', async (url, options) => {
    requests.push({ url, options });
    return new URL(url).pathname === '/auth/v1/user'
      ? Response.json({ id: owner }) : String(url).includes('consume_collection_quota')
        ? Response.json({ allowed: true, retry_after: 0 }) : Response.json({ title: 'Mock Album' });
  });
  const result = await require('../netlify/functions/discogs.js').handler({
    httpMethod: 'GET', headers: { authorization: 'Bearer test-owner' }, queryStringParameters: { id: '123' }
  });
  assert.equal(result.statusCode, 200);
  assert.equal(JSON.parse(result.body).title, 'Mock Album');
  assert.equal(requests.length, 3);
  assert.equal(requests[1].options.headers.Authorization, 'Bearer test-owner');
  assert.notEqual(requests[2].options.headers.Authorization, 'Bearer test-owner');
});
