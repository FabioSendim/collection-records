const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { PGlite } = require('@electric-sql/pglite');

function limits(data, status = 200) {
  const calls = [], errors = [];
  const context = {
    module: { exports: {} }, Headers, AbortSignal,
    require: () => ({ SUPABASE_URL: 'https://quota.test', PUBLISHABLE_KEY: 'public-key' }),
    console: { error: (...args) => errors.push(args) },
    fetch: async (url, options) => {
      calls.push({ url, options });
      return { ok: status === 200, status, json: async () => data };
    }
  };
  runInNewContext(readFileSync(join(__dirname, '..', 'netlify', 'lib', 'server-limits.js'), 'utf8'), context);
  return { ...context.module.exports, calls, errors };
}

test('quota checks forward owner credentials and fail closed with clear retry information', async () => {
  const accepted = limits({ allowed: true, retry_after: 0 });
  await accepted.consumeQuota({ authorization: 'Bearer owner' }, 'ai');
  assert.equal(accepted.calls[0].url, 'https://quota.test/rest/v1/rpc/consume_collection_quota');
  assert.equal(accepted.calls[0].options.headers.Authorization, 'Bearer owner');
  assert.equal(accepted.calls[0].options.body, '{"service_name":"ai"}');
  assert.ok(accepted.calls[0].options.signal);
  const denied = limits({ allowed: false, retry_after: 3600 });
  await assert.rejects(denied.consumeQuota({}, 'ai'), error => {
    const response = denied.errorResponse(error);
    assert.equal(response.statusCode, 429);
    assert.equal(response.headers['Retry-After'], '3600');
    assert.match(JSON.parse(response.body).error, /AI request quota/);
    return true;
  });
  for (const f of [limits({}, 404), limits(null), limits({ allowed: false, retry_after: 0 })]) {
    await assert.rejects(f.consumeQuota({}, 'ai'), error => error.status === 503);
    assert.equal(f.errors.length, 1);
  }
});

test('PostgreSQL quotas enforce exact minute/day caps, reset UTC windows and reject non-owners', async () => {
  const db = new PGlite();
  try {
    await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('test.owner',true),'')::uuid $$;");
    await db.exec(readFileSync(join(__dirname, '..', 'supabase', 'setup.sql'), 'utf8'));
    const consume = async service => (await db.query('select public.consume_collection_quota($1) as quota', [service])).rows[0].quota;
    await assert.rejects(consume('ai'), /Only the collection owner/);
    await db.query("select set_config('test.owner','e585fe35-5450-4588-b33a-0098fbf93415',false)");
    await assert.rejects(consume('unknown'), /Unknown server service/);
    await db.exec("set timezone to 'Pacific/Honolulu'; begin");
    for (const [service, minute, day] of [['discogs', 45, 5000], ['images', 120, 5000], ['ai', 10, 200]]) {
      for (let i = 0; i < minute; i++) assert.deepEqual(await consume(service), { allowed: true, retry_after: 0 });
      const denied = await consume(service);
      assert.equal(denied.allowed, false);
      assert.ok(denied.retry_after >= 1 && denied.retry_after <= 60);
      const usage = async () => (await db.query('select minute_used,day_used from public.collection_service_usage where service=$1', [service])).rows[0];
      assert.deepEqual(await usage(), { minute_used: minute, day_used: minute });
      await db.query("update public.collection_service_usage set minute_start=minute_start-interval '1 minute',day_used=$2 where service=$1", [service, day - 1]);
      assert.equal((await consume(service)).allowed, true);
      assert.deepEqual(await usage(), { minute_used: 1, day_used: day });
      const dayDenied = await consume(service);
      const expected = (await db.query("select ceil(extract(epoch from (date_trunc('day',now() at time zone 'UTC') at time zone 'UTC')+interval '1 day'-now()))::int as seconds")).rows[0].seconds;
      assert.deepEqual(dayDenied, { allowed: false, retry_after: expected });
      assert.deepEqual(await usage(), { minute_used: 1, day_used: day });
      await db.query("update public.collection_service_usage set minute_start=minute_start-interval '1 minute',day_start=day_start-interval '1 day' where service=$1", [service]);
      assert.equal((await consume(service)).allowed, true);
      assert.deepEqual(await usage(), { minute_used: 1, day_used: 1 });
    }
    await db.exec('commit');
    await db.exec(readFileSync(join(__dirname, '..', 'supabase', 'setup.sql'), 'utf8'));
    assert.deepEqual((await db.query('select minute_used,day_used from public.collection_service_usage')).rows,
      Array.from({ length: 3 }, () => ({ minute_used: 1, day_used: 1 })), 'rerunning setup does not reset quotas');
    await db.query("select set_config('test.owner','11111111-1111-1111-1111-111111111111',false)");
    await db.exec('set role authenticated');
    assert.equal((await db.query('select * from public.collection_service_usage')).rows.length, 0);
    await assert.rejects(consume('ai'), /Only the collection owner/);
    await assert.rejects(db.query("update public.collection_service_usage set day_used=0"), /permission denied/);
  } finally { await db.close(); }
});
