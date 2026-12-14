const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

const owner = 'e585fe35-5450-4588-b33a-0098fbf93415';
const payload = { CSV: 'Artist,Title\nMock,Album', META: {}, EXTRA: {}, COVERS: {}, PORTRAITS: {} };
const restore = {
  wishlist: { expected_version: 0, items: [{ artist: 'Mock', title: 'Album' }] },
  favourites: { expected_version: 0, items: ['mock'] },
  journal: { expected_version: 0, items: [{ id: 'a'.repeat(32), key: 'mock', artist: 'Mock', title: 'Album', at: '2026-01-01T00:00:00.000Z' }] },
  prices: { expected_version: 0, prices: { 123: '0.00', ['manual-' + 'b'.repeat(32)]: '7.50' } }
};

test('atomic restore SQL validates authorization and rolls back all categories on failure', async () => {
  const db = new PGlite();
  try {
    await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('test.owner',true),'')::uuid $$;");
    await db.exec(readFileSync(join(__dirname, '..', 'supabase', 'setup.sql'), 'utf8'));
    const run = data => db.query('select (public.restore_collection(0,$1::jsonb,$2::jsonb)).version', [JSON.stringify(payload), JSON.stringify(data)]);
    await assert.rejects(run(restore), /Only the collection owner/);
    await db.query("select set_config('test.owner',$1,false)", [owner]);
    for (const failing of [
      { ...restore, journal: { ...restore.journal, expected_version: 9 } },
      { ...restore, journal: { expected_version: 0, items: [{ id: 'invalid' }] } },
      { ...restore, prices: { ...restore.prices, expected_version: 9 } },
      { ...restore, prices: { expected_version: 0, prices: { 123: 'bad' } } }
    ]) {
      await assert.rejects(run(failing));
      for (const name of ['state', 'wishlist', 'favourites', 'journal', 'prices']) {
        const result = await db.query('select version from public.collection_' + name);
        assert.equal(result.rows[0].version, 0, name + ' was partially restored');
      }
    }
    assert.equal((await run(restore)).rows[0].version, 1);
    for (const [name, expected] of Object.entries(restore)) {
      const { rows } = await db.query('select version,' + (name === 'prices' ? 'prices as items' : 'items') + ' from public.collection_' + name);
      assert.equal(rows[0].version, 1);
      if (name === 'journal') {
        assert.deepEqual((await db.query('select entry from public.collection_journal_entries')).rows.map(row => row.entry), expected.items);
        assert.deepEqual(rows[0].items, []);
      } else assert.deepEqual(rows[0].items, name === 'prices' ? expected.prices : expected.items);
    }
    await db.query('select public.restore_collection(1,$1::jsonb,$2::jsonb)', [JSON.stringify(payload), '{}']);
    assert.equal((await db.query('select version from public.collection_journal')).rows[0].version, 1);
    assert.equal((await db.query('select version from public.collection_prices')).rows[0].version, 1);
  } finally { await db.close(); }
});
