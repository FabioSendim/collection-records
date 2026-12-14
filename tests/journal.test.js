const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');

const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
const code = html.slice(html.indexOf('  async function changeJournal('), html.indexOf('  function newJournalId('));
const entry = id => ({ id: Buffer.from(id).toString('hex').padEnd(32, '0'), title: id });
const stableCloudJSON = value => JSON.stringify(value);

test('journal conflict retries merge an append with another device without duplication', async () => {
  let saved = [entry('other')], attempts = 0;
  const context = { cloud: { enabled: false }, validateJournal: value => value, stableCloudJSON, journal: [], loadJournal: async () => { context.journal = saved.slice(); },
    savePrivateJournal: async next => {
      if (++attempts === 1) { saved.push(entry('concurrent')); throw Object.assign(new Error('conflict'), { code: '40001' }); }
      saved = next;
    } };
  runInNewContext(code, context);
  await context.changeJournal([entry('mine')], []);
  assert.deepEqual(Array.from(saved, value => value.title), ['other', 'concurrent', 'mine']);
  await context.changeJournal([entry('mine')], []);
  assert.equal(attempts, 2);
});

test('journal rollback removes only its entry and preserves newer dates', async () => {
  let saved = [entry('mine'), entry('newer')];
  const context = { cloud: { enabled: false }, validateJournal: value => value, stableCloudJSON, journal: [], loadJournal: async () => { context.journal = saved.slice(); },
    savePrivateJournal: async next => { saved = next; } };
  runInNewContext(code, context);
  await context.changeJournal([], [entry('mine').id]);
  assert.deepEqual(Array.from(saved, value => value.title), ['newer']);
});

test('persistent journal conflicts stop after three attempts and other failures do not retry', async () => {
  for (const codeValue of ['40001', 'offline']) {
    let attempts = 0;
    const context = { cloud: { enabled: false }, validateJournal: value => value, stableCloudJSON, journal: [], loadJournal: async () => {},
      savePrivateJournal: async () => { attempts++; throw Object.assign(new Error(codeValue), { code: codeValue }); } };
    runInNewContext(code, context);
    await assert.rejects(context.changeJournal([entry('mine')], []), new RegExp(codeValue));
    assert.equal(attempts, codeValue === '40001' ? 3 : 1);
  }
});

test('hosted journal changes retry only the affected entries, never the full history', async () => {
  let serverVersion = 0, attempts = 0;
  const bodies = [], mine = entry('mine');
  const context = { cloud: { enabled: true }, validateJournal: value => value, journalVersion: 0,
    loadJournal: async () => { context.journalVersion = serverVersion; },
    cloudRequest: async (path, options) => {
      assert.equal(path, '/rest/v1/rpc/change_collection_journal');
      bodies.push(JSON.parse(options.body));
      if (++attempts === 1) { serverVersion++; throw Object.assign(new Error('conflict'), { code: '40001' }); }
      return { version: ++serverVersion };
    } };
  runInNewContext(code, context);
  await context.changeJournal([mine], []);
  assert.deepEqual(bodies.map(body => body.added), [[mine], [mine]]);
  assert.deepEqual(bodies.map(body => body.expected_version), [0, 1]);
  assert.ok(bodies.every(body => !Object.hasOwn(body, 'new_items')));
});

test('late journal-page responses cannot replace a newer page or search', async () => {
  const callbacks = [], elements = new Map();
  let renders = 0;
  const context = { cloud: { enabled: true }, journalRequest: 0, journalPage: 0, JOURNAL_PAGE_SIZE: 20,
    validateJournal: value => value, renderJournal: () => { renders++; },
    $: id => { if (!elements.has(id)) elements.set(id, { value: '' }); return elements.get(id); },
    cloudRequest: () => new Promise(resolve => callbacks.push(resolve)) };
  runInNewContext(code, context);
  const first = context.refreshJournalPage();
  context.journalPage = 1;
  const second = context.refreshJournalPage();
  const result = title => ({ version: 0, total: 40, match_count: 40, month_count: 0,
    items: Array.from({ length: 20 }, (_, i) => ({ id: i, title })) });
  callbacks[1](result('newer')); await second;
  callbacks[0](result('older')); await first;
  assert.equal(context.journal[0].title, 'newer');
  assert.equal(renders, 1);
});
