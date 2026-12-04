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
