const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

const sql = readFileSync(join(__dirname, '..', 'supabase', 'setup.sql'), 'utf8');
const owner = 'e585fe35-5450-4588-b33a-0098fbf93415';
const payload = { CSV: 'Artist,Title\nMock,Album', META: {}, EXTRA: {}, COVERS: {}, PORTRAITS: {} };
const legacy = { id: 'c'.repeat(32), key: 'mock', artist: 'Beyonc\u00e9', title: 'Album', at: '2026-01-01T00:00:00.000Z' };
const play = { ...legacy, id: 'a'.repeat(32), at: '2026-02-01T00:00:00.000Z' };

test('journal migration, atomic plays and retained complete snapshots work in PostgreSQL', async () => {
  const db = new PGlite();
  const query = (text, params = []) => db.query(text, params);
  const state = async () => (await query('select version,payload from public.collection_state')).rows[0];
  const snapshots = async () => (await query('select * from public.collection_backups order by id desc')).rows;
  try {
    await db.exec("create role anon; create role authenticated; create schema auth; grant usage on schema auth to authenticated; create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('test.owner',true),'')::uuid $$;");
    await db.exec(sql.slice(0, sql.indexOf('create table if not exists public.collection_journal_entries')).replace('\nbegin;\n', '\n'));
    await query('insert into public.collection_journal(items) values($1::jsonb)', [JSON.stringify([legacy])]);
    await db.exec(sql);
    assert.deepEqual((await query('select entry from public.collection_journal_entries')).rows.map(row => row.entry), [legacy]);
    await query("select set_config('test.owner',$1,false)", [owner]);
    await query('select public.change_collection_journal(0,$1::jsonb,$2::jsonb)', ['[]', JSON.stringify([legacy.id])]);
    await db.exec(sql);
    assert.equal((await query('select count(*)::int as count from public.collection_journal_entries')).rows[0].count, 0);
    await assert.rejects(query('select public.save_collection_journal(1,$1::jsonb)', [JSON.stringify([legacy])]), /upgraded/);
    await query('select public.change_collection_journal(1,$1::jsonb,$2::jsonb)', [JSON.stringify([legacy]), '[]']);
    await query('select public.save_collection_prices(0,$1::jsonb)', ['{"123":"1.00"}']);
    await query('select public.save_collection_wishlist(0,$1::jsonb)', ['[{"artist":"Mock","title":"Wish"}]']);
    await query('select public.save_collection_favourites(0,$1::jsonb)', ['["mock"]']);
    await query('select public.save_collection(0,$1::jsonb)', [JSON.stringify(payload)]);
    const page = (await query("select public.journal_page('BEYONCE',0,20,'2026-01-01T00:00:00Z','2026-02-01T00:00:00Z') as page")).rows[0].page;
    assert.equal(page.match_count, 1);
    assert.equal(page.month_count, 1);
    assert.deepEqual(page.items, [legacy]);

    const changed = { ...payload, CSV: 'Artist,Title\nMock,Played' };
    const log = (version, data, operation) => query('select public.save_collection_play($1,$2::jsonb,$3::jsonb)',
      [version, JSON.stringify(data), JSON.stringify(operation)]);
    await assert.rejects(log(1, changed, { key: 'mock', add: { ...play, id: 'invalid' }, remove: null }));
    assert.equal((await state()).version, 1);
    assert.equal((await snapshots()).length, 0);
    await log(1, changed, { key: 'mock', add: play, remove: null });
    assert.equal((await state()).version, 2);
    assert.equal((await query('select count(*)::int as count from public.collection_journal_entries')).rows[0].count, 2);
    assert.equal((await snapshots()).length, 1, 'one snapshot per atomic transaction');
    assert.deepEqual((await snapshots())[0].snapshot.journal, [legacy]);
    await assert.rejects(log(1, changed, { key: 'mock', add: play, remove: null }));
    assert.equal((await snapshots()).length, 1);
    await log(2, payload, { key: 'mock', add: null, remove: play.id });
    assert.equal((await state()).version, 3);
    await assert.rejects(log(3, changed, { key: 'mock', add: null, remove: play.id }));
    assert.equal((await state()).version, 3);

    for (let i = 0; i < 32; i++) {
      await query('select public.save_collection($1,$2::jsonb)', [3 + i, JSON.stringify({ ...payload, CSV: 'Mock,' + i })]);
    }
    assert.equal((await snapshots()).length, 30);
    const selected = (await snapshots())[0];
    assert.deepEqual(selected.snapshot.prices, { 123: '1.00' });
    assert.deepEqual(selected.snapshot.favourites, ['mock']);
    assert.deepEqual(selected.snapshot.wishlist, [{ artist: 'Mock', title: 'Wish' }]);
    await query('select public.save_collection_prices(1,$1::jsonb)', ['{"123":"9.99"}']);
    await query('select public.save_collection_wishlist(1,$1::jsonb)', ['[]']);
    await query('select public.save_collection_favourites(1,$1::jsonb)', ['[]']);
    await query('select public.change_collection_journal(4,$1::jsonb,$2::jsonb)', ['[]', JSON.stringify([legacy.id])]);
    const versions = { collection: 35, prices: 2, wishlist: 2, favourites: 2, journal: 5 };
    await assert.rejects(query('select public.restore_collection_backup($1,$2::jsonb)', [selected.id, JSON.stringify({ ...versions, prices: 99 })]));
    assert.equal((await state()).version, 35);
    assert.equal((await snapshots()).length, 30);
    await query('select public.restore_collection_backup($1,$2::jsonb)', [selected.id, JSON.stringify(versions)]);
    assert.deepEqual((await state()).payload, selected.snapshot.collection);
    assert.equal((await state()).version, 36);
    assert.equal((await snapshots()).length, 30);
    assert.equal((await snapshots())[0].collection_version, 35, 'restore backs up the previous state');
    assert.deepEqual((await query('select prices from public.collection_prices')).rows[0].prices, selected.snapshot.prices);
    assert.deepEqual((await query('select items from public.collection_favourites')).rows[0].items, selected.snapshot.favourites);
    assert.deepEqual((await query('select items from public.collection_wishlist')).rows[0].items, selected.snapshot.wishlist);
    assert.deepEqual((await query('select entry from public.collection_journal_entries')).rows.map(row => row.entry), selected.snapshot.journal);
    const fields = { ...payload, CSV: 'Mock,Delta play' };
    delete fields.EXTRA;
    await query('select public.save_collection_play_delta(36,$1::jsonb,$2::jsonb,$3::jsonb)',
      [JSON.stringify(fields), '{}', JSON.stringify({ key: 'mock', add: null, remove: null })]);
    assert.equal((await state()).version, 37);
    assert.deepEqual((await state()).payload.EXTRA, {});
    const additions = Array.from({ length: 30 }, (_, i) => ({
      ...legacy, id: (i + 1).toString(16).padStart(32, '0'), artist: 'Mock',
      at: `2026-03-${String(i + 1).padStart(2, '0')}T00:00:00.000Z`
    }));
    await query('select public.change_collection_journal(6,$1::jsonb,$2::jsonb)', [JSON.stringify(additions), '[]']);
    for (const [number, count] of [[0, 20], [1, 11]]) {
      const result = (await query("select public.journal_page('',$1,20,'2026-03-01T00:00:00Z','2026-04-01T00:00:00Z') as page", [number])).rows[0].page;
      assert.equal(result.total, 31);
      assert.equal(result.month_count, 30);
      assert.equal(result.items.length, count);
    }

    await query("select set_config('test.owner',$1,false)", ['00000000-0000-0000-0000-000000000000']);
    await db.exec('set role authenticated');
    assert.equal((await query('select id from public.collection_backups')).rows.length, 0);
    assert.equal((await query('select id from public.collection_journal_entries')).rows.length, 0);
    await assert.rejects(query('select public.restore_collection_backup($1,$2::jsonb)', [selected.id, JSON.stringify(versions)]), /Only the collection owner/);
  } finally { await db.close(); }
});

test('clearing the journal is atomic, versioned and backed up without changing the collection', async () => {
  const db = new PGlite();
  const query = (text, params = []) => db.query(text, params);
  try {
    await db.exec("create role anon; create role authenticated; create schema auth; grant usage on schema auth to authenticated; create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('test.owner',true),'')::uuid $$;");
    await db.exec(sql);
    const definitions = (await query(`select proname, pg_get_functiondef(oid) as definition
      from pg_proc where pronamespace = 'public'::regnamespace
      and proname in ('clear_collection_journal', 'save_collection_journal')`)).rows;
    assert.equal(definitions.length, 2);
    for (const { definition } of definitions) {
      assert.match(definition, /delete\s+from\s+public\.collection_journal_entries\s+where\s+id\s+is\s+not\s+null\s*;/i);
    }
    await query("select set_config('test.owner',$1,false)", [owner]);
    await query('select public.save_collection(0,$1::jsonb)', [JSON.stringify(payload)]);
    const entries = Array.from({ length: 101 }, (_, i) => ({
      ...legacy, id: (i + 1).toString(16).padStart(32, '0')
    }));
    await query('select public.change_collection_journal(0,$1::jsonb,$2::jsonb)', [JSON.stringify(entries.slice(0, 100)), '[]']);
    await query('select public.change_collection_journal(1,$1::jsonb,$2::jsonb)', [JSON.stringify(entries.slice(100)), '[]']);
    await assert.rejects(query('select public.clear_collection_journal(1)'), /changed on another device/);
    await query("select set_config('test.owner',$1,false)", ['00000000-0000-0000-0000-000000000000']);
    await assert.rejects(query('select public.clear_collection_journal(2)'), /Only the collection owner/);
    assert.equal((await query('select count(*)::int as count from public.collection_journal_entries')).rows[0].count, 101);
    await query("select set_config('test.owner',$1,false)", [owner]);
    assert.equal((await query('select public.clear_collection_journal(2) as result')).rows[0].result.version, 3);
    assert.equal((await query('select count(*)::int as count from public.collection_journal_entries')).rows[0].count, 0);
    assert.deepEqual((await query('select version,payload from public.collection_state')).rows[0], { version: 1, payload });
    const backup = (await query('select snapshot from public.collection_backups order by id desc limit 1')).rows[0].snapshot;
    assert.equal(backup.journal.length, 101);
    assert.deepEqual(backup.collection, payload);
  } finally { await db.close(); }
});
