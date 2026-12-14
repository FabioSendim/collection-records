const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');

const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
const code = html.slice(html.indexOf('  async function changeJournal('), html.indexOf('  function newJournalId('));
const entry = id => ({ id, title: 'Mock album' });
const stableCloudJSON = value => JSON.stringify(value);

test('journal conflict retries merge an append with another device without duplication', async () => {
  let saved = [entry('other')], attempts = 0;
  const context = { stableCloudJSON, journal: [], loadJournal: async () => { context.journal = saved.slice(); },
    savePrivateJournal: async next => {
      if (++attempts === 1) { saved.push(entry('concurrent')); throw Object.assign(new Error('conflict'), { code: '40001' }); }
      saved = next;
    } };
  runInNewContext(code, context);
  await context.changeJournal([entry('mine')], []);
  assert.deepEqual(Array.from(saved, value => value.id), ['other', 'concurrent', 'mine']);
  await context.changeJournal([entry('mine')], []);
  assert.equal(attempts, 2);
});

test('journal rollback removes only its entry and preserves newer dates', async () => {
  let saved = [entry('mine'), entry('newer')];
  const context = { stableCloudJSON, journal: [], loadJournal: async () => { context.journal = saved.slice(); },
    savePrivateJournal: async next => { saved = next; } };
  runInNewContext(code, context);
  await context.changeJournal([], ['mine']);
  assert.deepEqual(Array.from(saved, value => value.id), ['newer']);
});

test('persistent journal conflicts stop after three attempts and other failures do not retry', async () => {
  for (const codeValue of ['40001', 'offline']) {
    let attempts = 0;
    const context = { stableCloudJSON, journal: [], loadJournal: async () => {},
      savePrivateJournal: async () => { attempts++; throw Object.assign(new Error(codeValue), { code: codeValue }); } };
    runInNewContext(code, context);
    await assert.rejects(context.changeJournal([entry('mine')], []), new RegExp(codeValue));
    assert.equal(attempts, codeValue === '40001' ? 3 : 1);
  }
});
