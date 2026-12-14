const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');

const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
const sessionKey = 'collection-owner-session';
const helpers = html.slice(html.indexOf('  function cloudClearSession('), html.indexOf('  async function cloudDecode('));
const startup = html.slice(html.indexOf('  async function cloudStart('), html.indexOf('  function cloudSnapshot('));
const login = html.slice(html.indexOf("  $('cloud-login-form').addEventListener("), html.indexOf("  $('cloud-save-btn').addEventListener("));
const logout = html.slice(html.indexOf("  $('cloud-logout-btn').addEventListener("), html.indexOf("  window.addEventListener('offline'"));

function storage() {
  const items = new Map();
  return {
    getItem: key => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, value),
    removeItem: key => items.delete(key)
  };
}

function session(patch = {}) {
  return { user: { id: 'owner' }, access_token: 'access', refresh_token: 'refresh', expires_in: 3600, ...patch };
}

function app(localStorage = storage(), sessionStorage = storage()) {
  const elements = new Map();
  const requests = [];
  const notices = [];
  const context = {
    cloud: { owner: 'owner', enabled: true, session: null, rememberSession: false },
    privatePrices: { busy: false },
    wishlistBusy: false, favouritesBusy: false, journalBusy: false,
    localStorage, sessionStorage,
    DATA: {},
    document: { body: { classList: { remove() {} } } },
    location: { reload() { context.reloaded = true; } },
    $: id => {
      if (!elements.has(id)) {
        elements.set(id, {
          value: '', checked: false,
          addEventListener(event, callback) { this[event] = callback; }
        });
      }
      return elements.get(id);
    },
    cloudRequest: async (path, options, authenticated) => {
      requests.push({ path, options, authenticated });
      if (path === '/auth/v1/user') return { id: 'owner' };
      if (path.startsWith('/rest/')) return [{ version: 0, payload: null }];
      return session();
    },
    cloudStatus() {},
    htmlBackupStore: async () => null,
    notify: message => notices.push(message),
    flushNotes() {}
  };
  runInNewContext(helpers + startup + login + logout, context);
  return { context, elements, requests, notices };
}

async function signIn(context, remember = false) {
  context.$('cloud-email').value = 'owner@example.test';
  context.$('cloud-password').value = 'test-password';
  context.$('cloud-remember').checked = remember;
  await context.$('cloud-login-form').submit({ preventDefault() {} });
}

test('default sign-in stays temporary and preserves existing tab sessions', async () => {
  const { context } = app();
  await signIn(context);
  assert.equal(context.reloaded, true);
  assert.equal(context.localStorage.getItem(sessionKey), null);
  assert.ok(context.sessionStorage.getItem(sessionKey));
  assert.equal(context.$('cloud-password').value, '');

  const sameTab = app(context.localStorage, context.sessionStorage).context;
  await sameTab.cloudStart();
  assert.equal(sameTab.cloud.session.user.id, 'owner');
  assert.equal(sameTab.cloud.rememberSession, false);

  const reopened = app(context.localStorage).context;
  await reopened.cloudStart();
  assert.equal(reopened.cloud.session, null);
});

test('remembered sign-in survives reopening and saves refreshed tokens persistently', async () => {
  const { context } = app();
  context.sessionStorage.setItem(sessionKey, JSON.stringify(session()));
  await signIn(context, true);
  assert.equal(context.reloaded, true);
  assert.equal(context.sessionStorage.getItem(sessionKey), null);
  const saved = JSON.parse(context.localStorage.getItem(sessionKey));
  assert.equal(saved.password, undefined);
  saved.expires_at = 0;
  context.localStorage.setItem(sessionKey, JSON.stringify(saved));

  const { context: reopened, requests } = app(context.localStorage);
  reopened.cloudRequest = async (path, options) => {
    requests.push({ path, options });
    if (path.includes('grant_type=refresh_token')) return session({ refresh_token: 'rotated' });
    if (path === '/auth/v1/user') return { id: 'owner' };
    return [{ version: 0, payload: null }];
  };
  await reopened.cloudStart();
  assert.equal(reopened.cloud.session.user.id, 'owner');
  assert.equal(reopened.cloud.rememberSession, true);
  assert.equal(JSON.parse(reopened.localStorage.getItem(sessionKey)).refresh_token, 'rotated');
  assert.equal(reopened.sessionStorage.getItem(sessionKey), null);
  assert.equal(JSON.parse(requests[0].options.body).refresh_token, 'refresh');
});

test('choosing temporary sign-in removes a previously remembered session', async () => {
  const { context } = app();
  context.localStorage.setItem(sessionKey, JSON.stringify(session()));
  await signIn(context);
  assert.equal(context.localStorage.getItem(sessionKey), null);
  assert.ok(context.sessionStorage.getItem(sessionKey));
});

test('sign-out removes both saved sessions and leaves reopened app signed out', async () => {
  const { context, requests } = app();
  await signIn(context, true);
  context.sessionStorage.setItem(sessionKey, JSON.stringify(session()));
  await context.$('cloud-logout-btn').click();
  assert.equal(requests.at(-1).path, '/auth/v1/logout');
  assert.equal(context.cloud.session, null);
  assert.equal(context.localStorage.getItem(sessionKey), null);
  assert.equal(context.sessionStorage.getItem(sessionKey), null);
  const reopened = app(context.localStorage).context;
  await reopened.cloudStart();
  assert.equal(reopened.cloud.session, null);
});

test('sign-out waits for an in-flight private price save', async () => {
  const { context, requests, notices } = app();
  await signIn(context);
  context.privatePrices.busy = true;
  await context.$('cloud-logout-btn').click();
  assert.notEqual(requests.at(-1).path, '/auth/v1/logout');
  assert.match(notices.at(-1), /pending cloud changes/);
  assert.ok(context.cloud.session);
});

test('sign-out waits for an in-flight favourites save', async () => {
  const { context, requests, notices } = app();
  await signIn(context);
  context.favouritesBusy = true;
  await context.$('cloud-logout-btn').click();
  assert.notEqual(requests.at(-1).path, '/auth/v1/logout');
  assert.match(notices.at(-1), /pending cloud changes/);
});

test('sign-out waits for an in-flight journal save', async () => {
  const { context, requests, notices } = app();
  await signIn(context);
  context.journalBusy = true;
  await context.$('cloud-logout-btn').click();
  assert.notEqual(requests.at(-1).path, '/auth/v1/logout');
  assert.match(notices.at(-1), /pending cloud changes/);
});

test('rejected remembered refresh clears credentials and reports the error', async () => {
  const { context, notices } = app();
  context.localStorage.setItem(sessionKey, JSON.stringify(session({ expires_at: 0 })));
  const request = context.cloudRequest;
  context.cloudRequest = async (path, options) => {
    if (path.includes('grant_type=refresh_token')) throw new Error('Refresh token revoked');
    return request(path, options);
  };
  await context.cloudStart();
  assert.equal(context.cloud.session, null);
  assert.equal(context.localStorage.getItem(sessionKey), null);
  assert.equal(context.sessionStorage.getItem(sessionKey), null);
  assert.match(notices[0], /Refresh token revoked/);
  assert.notEqual(context.cloud.ready, true);
});

test('signed-out startup never requests collection data or exposes embedded data', async () => {
  const { context, requests } = app();
  context.DATA = { CSV: 'private backup', EXTRA: { private: true }, COVERS: { 1: 'private' } };
  await context.cloudStart();
  assert.equal(requests.length, 0);
  assert.equal(context.DATA.CSV, '');
  assert.equal(Object.keys(context.DATA.COVERS).length, 0);
  assert.notEqual(context.cloud.ready, true);
  assert.match(context.$('collection-login-status').textContent, /Sign in/);
});

test('owner startup authenticates collection reads', async () => {
  const { context, requests } = app();
  context.sessionStorage.setItem(sessionKey, JSON.stringify(session({ expires_at: 9999999999 })));
  await context.cloudStart();
  const read = requests.find(request => request.path.includes('/collection_state'));
  assert.equal(read.authenticated, true);
  assert.equal(context.cloud.ready, true);
});

test('remembered sign-in still rejects non-owner accounts', async () => {
  const { context } = app();
  context.cloudRequest = async () => session({ user: { id: 'visitor' } });
  await signIn(context, true);
  assert.match(context.$('cloud-login-status').textContent, /not the collection owner/);
  assert.equal(context.reloaded, undefined);
  assert.equal(context.localStorage.getItem(sessionKey), null);
});

test('persistent storage failure is shown instead of claiming sign-in succeeded', async () => {
  const { context } = app();
  context.localStorage.setItem = () => { throw new Error('Storage unavailable'); };
  await signIn(context, true);
  assert.match(context.$('cloud-login-status').textContent, /Storage unavailable/);
  assert.equal(context.reloaded, undefined);
  assert.equal(context.cloud.session, null);
});

test('concurrent requests share one refresh and failed refreshes remain retryable', async () => {
  const { context } = app();
  context.cloud.session = session({ expires_at: 0 });
  let calls = 0, release;
  context.cloudRequest = () => { calls++; return new Promise(resolve => { release = resolve; }); };
  const first = context.cloudRefreshSession(), second = context.cloudRefreshSession();
  assert.equal(calls, 1);
  release(session());
  await Promise.all([first, second]);
  context.cloud.session.expires_at = 0;
  context.cloudRequest = async () => { throw new Error('offline'); };
  await assert.rejects(context.cloudRefreshSession(), /offline/);
  assert.equal(context.cloud.refreshPromise, null);
  context.cloudRequest = async () => session();
  await context.cloudRefreshSession();
});

test('a refresh response cannot restore a signed-out session', async () => {
  const { context } = app();
  context.cloud.session = session({ expires_at: 0 });
  let release;
  context.cloudRequest = () => new Promise(resolve => { release = resolve; });
  const refreshing = context.cloudRefreshSession();
  context.cloudClearSession();
  release(session());
  await assert.rejects(refreshing, /session changed/);
  assert.equal(context.cloud.session, null);
  assert.equal(context.sessionStorage.getItem(sessionKey), null);
});

test('Web Locks let a second tab reuse the first remembered refresh', async () => {
  const shared = storage();
  shared.setItem(sessionKey, JSON.stringify(session({ expires_at: 0 })));
  let queued = Promise.resolve(), calls = 0;
  const locks = { request: (name, callback) => {
    const next = queued.then(callback);
    queued = next.catch(() => {});
    return next;
  } };
  const contexts = [app(shared).context, app(shared).context];
  for (const context of contexts) {
    context.navigator = { locks };
    context.cloud.rememberSession = true;
    context.cloud.session = JSON.parse(shared.getItem(sessionKey));
    context.cloudRequest = async () => { calls++; return session({ refresh_token: 'rotated' }); };
  }
  await Promise.all(contexts.map(context => context.cloudRefreshSession()));
  assert.equal(calls, 1);
  assert.equal(contexts[1].cloud.session.refresh_token, 'rotated');
});

test('helper requests include the refreshed bearer token without changing request options', async () => {
  const { context } = app();
  context.Headers = Headers;
  context.FN = '/.netlify/functions/';
  context.cloud.session = session({ expires_at: 0 });
  context.cloudRequest = async () => session({ access_token: 'rotated' });
  let request;
  context.fetch = async (url, options) => { request = { url, options }; return {}; };
  runInNewContext(html.slice(html.indexOf('  async function serverFetch('), html.indexOf('  async function checkServer(')), context);
  await context.serverFetch('summary', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(request.url, '/.netlify/functions/summary');
  assert.equal(request.options.headers.get('authorization'), 'Bearer rotated');
  assert.equal(request.options.headers.get('content-type'), 'application/json');
  assert.equal(request.options.body, '{}');
});

test('sign-out keeps this tab private when notifying other tabs fails', async () => {
  const { context } = app();
  await signIn(context);
  delete context.reloaded;
  context.localStorage.setItem = () => { throw new Error('Storage full'); };
  context.console = { error() {} };
  context.document.body.classList.add = name => { context.locked = name; };
  context.document.querySelectorAll = () => [{ close() { context.closed = true; } }];
  await context.$('cloud-logout-btn').click();
  assert.equal(context.cloud.session, null);
  assert.equal(context.locked, 'collection-locked');
  assert.equal(context.closed, true);
  assert.equal(context.$('collection-login').hidden, false);
  assert.match(context.$('collection-login-status').textContent, /Signed out.*notified/);
});
