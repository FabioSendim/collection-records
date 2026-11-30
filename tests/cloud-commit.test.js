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
