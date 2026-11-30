const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');

const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
const requestCode = html.slice(html.indexOf('  async function cloudRequest('), html.indexOf('  function cloudClearSession('));

function requester(fetch) {
  let timeout;
  const context = {
    cloud: { key: 'public-key', url: 'https://cloud.test' },
    fetch,
    AbortController,
    setTimeout(callback, ms) { assert.equal(ms, 30000); timeout = callback; return 1; },
    clearTimeout() {}
  };
  runInNewContext(requestCode, context);
  return { request: context.cloudRequest, expire: () => timeout() };
}

test('cloud timeouts explain that the request expired and can be retried', async () => {
  const { request, expire } = requester((url, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener('abort', () => {
      reject(Object.assign(new Error('Fetch is aborted'), { name: 'AbortError' }));
    });
  }));
  const pending = request('/rest/v1/save', {}, false);
  expire();
  await assert.rejects(pending, /timed out after 30 seconds.*retry/);
});

test('browser-aborted cloud requests have an actionable message', async () => {
  const { request } = requester(async () => {
    throw Object.assign(new Error('Fetch is aborted'), { name: 'AbortError' });
  });
  await assert.rejects(request('/rest/v1/save', {}, false), /interrupted before a response.*retry/);
});

test('non-JSON cloud errors retain their HTTP status for save recovery', async () => {
  for (const status of [401, 502]) {
    const { request } = requester(async () => ({
      ok: false, status, text: async () => '<html>Gateway error</html>'
    }));
    await assert.rejects(request('/rest/v1/save', {}, false), err => {
      assert.equal(err.status, status);
      assert.equal(err.message, 'Cloud HTTP ' + status);
      return true;
    });
  }
});

test('invalid JSON in a successful cloud response is reported', async () => {
  const { request } = requester(async () => ({
    ok: true, status: 200, text: async () => '<html>Unexpected response</html>'
  }));
  await assert.rejects(request('/rest/v1/save', {}, false), /invalid JSON response \(HTTP 200\)/);
});
