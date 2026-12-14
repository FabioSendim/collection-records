const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');

const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
const commitCode = html.slice(html.indexOf('  function stableCloudJSON('), html.indexOf('  async function cloudSave('));

function commit(request) {
  const context = { cloudRequest: request };
  runInNewContext(commitCode, context);
  return context.cloudCommit;
}

test('ambiguous cloud save is confirmed when the exact payload reached the server', async () => {
  const payload = { CSV: 'collection', META: { bakedAt: '2026-01-01' }, COVERS: {} };
  const requests = [];
  const cloudCommit = commit(async (path) => {
    requests.push(path);
    if (path.includes('/rpc/')) throw new Error('request timed out');
    return [{ version: 8, payload: { COVERS: {}, META: { bakedAt: '2026-01-01' }, CSV: 'collection' } }];
  });
  assert.equal((await cloudCommit(payload, 7)).version, 8);
  assert.equal(requests.length, 2);
});

test('ambiguous cloud save remains retryable if the server version did not change', async () => {
  const failure = new Error('request timed out');
  const cloudCommit = commit(async (path) => {
    if (path.includes('/rpc/')) throw failure;
    return [{ version: 7, payload: null }];
  });
  await assert.rejects(cloudCommit({ CSV: 'collection' }, 7), error => error === failure);
});

test('ambiguous cloud save becomes a conflict if another payload was saved', async () => {
  const cloudCommit = commit(async path => {
    if (path.includes('/rpc/')) throw new Error('connection lost');
    return [{ version: 8, payload: { CSV: 'different collection' } }];
  });
  await assert.rejects(cloudCommit({ CSV: 'collection' }, 7), error => error.code === '40001');
});

test('cloud save reports when its final state cannot be checked', async () => {
  const cloudCommit = commit(async path => {
    if (path.includes('/rpc/')) throw new Error('request timed out');
    throw new Error('offline');
  });
  await assert.rejects(cloudCommit({ CSV: 'collection' }, 7), /status could not be verified.*offline/);
});

test('ordinary edits send only changed metadata entries', async () => {
  const baseline = {
    CSV: 'old', META: {}, COVERS: {}, PORTRAITS: {},
    EXTRA: { releaseDetails: { 1: { text: 'x'.repeat(4_000_000) }, 2: { title: 'old' }, 3: { title: 'removed' } }, bios: { a: { text: 'bio' } } }
  };
  const payload = {
    ...baseline, CSV: 'new',
    EXTRA: { releaseDetails: { 1: baseline.EXTRA.releaseDetails[1], 2: { title: 'new' } }, summaries: {} }
  };
  let path, body;
  const cloudCommit = commit(async (url, options) => {
    path = url; body = JSON.parse(options.body);
    return { version: 8 };
  });
  assert.equal((await cloudCommit(payload, 7, baseline)).version, 8);
  assert.equal(path, '/rest/v1/rpc/save_collection_delta');
  assert.ok(Buffer.byteLength(JSON.stringify(body)) < 1000);
  assert.deepEqual(body.extra_changes, {
    releaseDetails: { set: { 2: { title: 'new' } }, remove: ['3'] },
    bios: null,
    summaries: { set: {}, remove: [] }
  });
  assert.equal(body.new_fields.CSV, 'new');
  assert.equal(body.new_fields.EXTRA, undefined);
});

test('initial publication and unsupported metadata use a full snapshot', async () => {
  const paths = [];
  const cloudCommit = commit(async path => { paths.push(path); return { version: 1 }; });
  await cloudCommit({ EXTRA: {} }, 0, null);
  await cloudCommit({ EXTRA: { unusual: 'value' } }, 1, { EXTRA: {} });
  assert.deepEqual(paths, ['/rest/v1/rpc/save_collection', '/rest/v1/rpc/save_collection']);
});

test('a database statement timeout is a definitive failure and needs no verification read', async () => {
  const failure = Object.assign(new Error('statement timeout'), { code: '57014', status: 500 });
  let requests = 0;
  const cloudCommit = commit(async () => { requests++; throw failure; });
  await assert.rejects(cloudCommit({ EXTRA: {} }, 1), error => error === failure);
  assert.equal(requests, 1);
});

function writer(encode, commit) {
  const delays = [], statuses = [];
  const context = {
    cloudEncode: encode, cloudCommit: commit, cloud: { baseline: null },
    cloudStatus: message => statuses.push(message),
    setTimeout: (callback, delay) => { delays.push(delay); callback(); },
    console: { warn() {} }
  };
  const code = html.slice(html.indexOf('  async function cloudWrite('), html.indexOf('  async function cloudSave('));
  runInNewContext(code, context);
  return { write: context.cloudWrite, delays, statuses };
}

test('database timeouts retry the same snapshot with bounded backoff', async () => {
  const snapshot = { CSV: 'edited' }, payload = { CSV: 'encoded' };
  let encodes = 0, commits = 0;
  const { write, delays, statuses } = writer(async data => {
    assert.equal(data, snapshot);
    if (++encodes === 1) throw Object.assign(new Error('statement timeout'), { code: '57014' });
    return payload;
  }, async (data, version) => {
    assert.equal(JSON.stringify(data), JSON.stringify(payload));
    assert.equal(version, 7);
    if (++commits === 1) throw Object.assign(new Error('statement timeout'), { code: '57014' });
    return { version: 8 };
  });
  assert.equal((await write(snapshot, 7)).row.version, 8);
  assert.deepEqual(delays, [2000, 5000]);
  assert.match(statuses[0], /Uploading artwork.*Retrying/);
  assert.match(statuses[1], /Saving collection.*Retrying/);
});

test('persistent database timeouts stop after two retries and identify the phase', async () => {
  let attempts = 0;
  const { write, delays } = writer(async () => {
    attempts++;
    throw Object.assign(new Error('statement timeout'), { code: '57014' });
  }, async () => { throw new Error('unexpected commit'); });
  await assert.rejects(write({}, 1), err => err.code === '57014' && err.cloudPhase === 'Uploading artwork');
  assert.equal(attempts, 3);
  assert.deepEqual(delays, [2000, 5000]);
});

test('conflicts and unverified saves are not automatically retried', async () => {
  for (const failure of [
    Object.assign(new Error('conflict'), { code: '40001' }),
    new Error('Cloud save status could not be verified')
  ]) {
    const { write, delays } = writer(async () => ({}), async () => { throw failure; });
    await assert.rejects(write({}, 1), err => err === failure && err.cloudPhase === 'Saving collection');
    assert.deepEqual(delays, []);
  }
});

test('an edit during pending cleanup remains dirty and is uploaded by the next save', async () => {
  const context = {
    cloud: { enabled: true, ready: true, session: {}, dirty: true, published: true,
      generation: 0, version: 7, persistence: Promise.resolve() },
    cloudCanEdit: () => true, cloudStatus() {}, cloudSaveError() {}, $: () => ({}),
    clearTimeout() {}, setTimeout: () => 1, console
  };
  let latest = 'old note', pending, inject = true;
  const writes = [];
  context.cloudSnapshot = () => ({ CSV: latest });
  context.cloudWrite = async data => {
    writes.push(data.CSV);
    return { row: { version: context.cloud.version + 1 }, payload: data };
  };
  context.htmlBackupStore = async (action, value) => {
    if (action === 'put') { pending = value; return; }
    pending = null;
    if (inject) {
      inject = false;
      await Promise.resolve();
      latest = 'new note';
      context.cloudChanged();
    }
  };
  runInNewContext(
    html.slice(html.indexOf('  function cloudPersist('), html.indexOf('  function cloudSaveError(')) +
    html.slice(html.indexOf('  async function cloudSave('), html.indexOf('  function $(id)')), context);
  await context.cloudSave();
  assert.equal(context.cloud.dirty, true);
  assert.equal(pending.data.CSV, 'new note');
  await context.cloudSave();
  assert.deepEqual(writes, ['old note', 'new note']);
  assert.equal(context.cloud.dirty, false);
});

test('an ambiguous atomic restore verifies every restored category', async () => {
  const context = { cloudRequest: async path => {
    if (path.includes('/rpc/')) throw new Error('response lost');
    if (path.includes('collection_state')) return [{ version: 8, payload: { CSV: 'restored' } }];
    return [{ version: 3, items: ['saved'] }];
  } };
  runInNewContext(commitCode, context);
  const restore = { favourites: { expected_version: 2, items: ['saved'] } };
  assert.equal((await context.cloudRestoreCommit({ CSV: 'restored' }, 7, restore)).version, 8);
  restore.favourites.items = ['different'];
  await assert.rejects(context.cloudRestoreCommit({ CSV: 'restored' }, 7, restore), err => err.code === '40001');
});

test('lost complete-import responses require private price confirmation too', async () => {
  let prices = { 123: '0.00' };
  const context = { cloudRequest: async path => {
    if (path.includes('/rpc/')) throw new Error('response lost');
    if (path.includes('collection_state')) return [{ version: 8, payload: { CSV: 'restored' } }];
    assert.ok(path.includes('select=version,prices'));
    return [{ version: 3, prices }];
  } };
  runInNewContext(commitCode, context);
  const restore = { prices: { expected_version: 2, prices: { 123: '0.00' } } };
  assert.equal((await context.cloudRestoreCommit({ CSV: 'restored' }, 7, restore)).version, 8);
  prices = { 123: '9.00' };
  await assert.rejects(context.cloudRestoreCommit({ CSV: 'restored' }, 7, restore), error => error.code === '40001');
});

test('retrying a failed restore keeps its original collection and transaction data', async () => {
  const attempts = [];
  const context = {
    cloud: { ready: true, dirty: true, published: true, generation: 0, version: 7 },
    cloudCanEdit: () => true, cloudSnapshot: () => ({ CSV: 'old displayed collection' }),
    cloudStatus() {}, cloudSaveError() {}, cloudPersist: async () => {}, htmlBackupStore: async () => {},
    $: () => ({}), clearTimeout() {}, setTimeout: () => 1,
    privatePrices: { version: 0, values: {} }, recs: [],
    cloudWrite: async (data, version, restore) => {
      attempts.push({ data, restore });
      if (attempts.length === 1) throw new Error('offline');
      return { row: { version: version + 1 }, payload: data };
    }
  };
  runInNewContext(html.slice(html.indexOf('  async function cloudSave('), html.indexOf('  function $(id)')), context);
  const backup = { CSV: 'restored collection' }, restore = {
    journal: { expected_version: 0, items: [] }, prices: { expected_version: 0, prices: { 123: '0.00' } }
  };
  await assert.rejects(context.cloudSave(backup, restore), /offline/);
  await context.cloudSave();
  assert.equal(attempts[1].data, backup);
  assert.equal(attempts[1].restore, restore);
  assert.equal(context.cloud.pendingRestore, null);
  assert.equal(context.privatePrices.version, 1);
  assert.deepEqual(context.privatePrices.values, { 123: '0.00' });
});

test('atomic play saves retain the small metadata-delta upload', async () => {
  const baseline = { CSV: 'old', META: {}, EXTRA: { releaseDetails: { 1: { text: 'x'.repeat(1_000_000) } } }, COVERS: {}, PORTRAITS: {} };
  let request;
  const context = { cloud: { baseline }, cloudRequest: async (path, options) => {
    request = { path, body: options.body }; return { version: 8 };
  } };
  runInNewContext(commitCode, context);
  await context.cloudPlayCommit({ ...baseline, CSV: 'new' }, 7, { key: 'mock', add: null, remove: null });
  assert.equal(request.path, '/rest/v1/rpc/save_collection_play_delta');
  assert.ok(Buffer.byteLength(request.body) < 1000);
});

test('lost atomic play responses require both collection and journal confirmation', async () => {
  let dateSaved = true;
  const payload = { CSV: 'played', EXTRA: {} };
  const context = { cloud: { baseline: null }, journalChangesSaved: async () => dateSaved,
    cloudRequest: async path => {
      if (path.includes('/rpc/')) throw new Error('response lost');
      return [{ version: 8, payload }];
    } };
  runInNewContext(commitCode, context);
  const operation = { key: 'mock', add: { id: 'a'.repeat(32) }, remove: null };
  assert.equal((await context.cloudPlayCommit(payload, 7, operation)).version, 8);
  dateSaved = false;
  await assert.rejects(context.cloudPlayCommit(payload, 7, operation), error => error.code === '40001');
});
