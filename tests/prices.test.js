const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');

const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
const parsing = html.slice(html.indexOf('  function parseCSV('), html.indexOf('  function toISO('));
const csvEscape = html.slice(html.indexOf('  function csvEscape('), html.indexOf('  function formatDateForCSV('));
const preview = html.slice(html.indexOf('  function previewPrices('), html.indexOf('  function pricePreviewMessage('));
const manualId = html.slice(html.indexOf('  function manualId('), html.indexOf('  function mediaStorageKey('));
const extraValue = html.slice(html.indexOf('  function extraValue('), html.indexOf('  function applySavedReleaseDetails('));
const context = {
  cloud: { enabled: true },
  privatePrices: { values: { '3': '5.00' } },
  byKey: { 'id:1': {}, 'id:2': {}, 'id:3': {}, 'id:4': {}, 'id:5': {} }
};
runInNewContext('function trim(s){return String(s == null ? "" : s).trim()}\n' + parsing + csvEscape + manualId + extraValue + preview, context);

test('euro prices accept comma, point and zero without confusing missing or invalid values', () => {
  for (const [input, expected] of [['12,34', '12.34'], ['6.78', '6.78'], ['0', '0.00'], ['', ''], ['1,5', '1.50']]) {
    assert.equal(context.normalizePrice(input), expected);
  }
  for (const input of ['-1', '1,234', '€2', '1.2.3']) assert.throws(() => context.normalizePrice(input));
});

test('complete backup prices preserve zero and manual IDs and distinguish absent columns from empty snapshots', () => {
  const id = 'manual-' + 'b'.repeat(32);
  const csv = 'Artist,Title,release_id,App Manual ID,Collection Buy Value EUR\n' +
    'A,One,1,,0\nA,Manual,,' + id + ',"7,50"\n';
  assert.deepEqual(JSON.parse(JSON.stringify(context.backupPrices(csv))), { '1': '0.00', [id]: '7.50' });
  assert.equal(context.backupPrices('Artist,Title,release_id\nA,One,1\n'), null);
  assert.deepEqual(JSON.parse(JSON.stringify(context.backupPrices('Artist,Title,release_id,Collection Buy Value\nA,One,1,\n'))), {});
  assert.throws(() => context.backupPrices(csv + 'A,Other copy,1,,5\n'), /Conflicting purchase prices/);
  assert.throws(() => context.backupPrices('Artist,Title,release_id,Collection Buy Value\nA,One,1,-2\n'));
});

test('public CSV removes every buy value column while preserving quoted newlines', () => {
  const csv = 'Artist,Title,release_id,Collection Buy Value €,Collection Buy Value extra,Notes\n' +
    'Artist,"Album,\nPart",1,"12,34",secret,"A note"\n';
  const result = context.withoutPublicPrices(csv);
  assert.equal(result, 'Artist,Title,release_id,Notes\r\nArtist,"Album,\nPart",1,A note\r\n');
  assert.throws(() => context.withoutPublicPrices('no header,12.34\n'));
});

test('price import skips missing, duplicated, invalid and already priced records', () => {
  const csv = 'Artist,Title,release_id,Collection Buy Value €\n' +
    'A,One,1,"12,34"\nA,Two,2,0\nA,Duplicate,4,8\nA,Duplicate,4,9\n' +
    'A,Existing,3,7\nA,Missing,99,1\nA,Invalid,5,-2\n';
  const result = context.previewPrices(csv);
  assert.deepEqual(JSON.parse(JSON.stringify(result.candidates)), { '1': '12.34', '2': '0.00' });
  assert.equal(result.duplicate, 2);
  assert.equal(result.unmatched, 1);
  assert.equal(result.existing, 1);
  assert.equal(result.invalid, 1);
  assert.throws(() => context.previewPrices('Artist,Title,release_id\nA,One,1\n'));
});

test('explicit replacement can restore prices from a backup', () => {
  const csv = 'Artist,Title,release_id,Collection Buy Value €\nA,Three,3,"7,50"\n';
  assert.equal(context.previewPrices(csv).existing, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(context.previewPrices(csv).candidates)), {});
  assert.deepEqual(JSON.parse(JSON.stringify(context.previewPrices(csv, true).candidates)), { '3': '7.50' });
});

test('duplicate release IDs remain ambiguous even when one copy has no price', () => {
  const csv = 'Artist,Title,release_id,Collection Buy Value €\nA,One,1,7\nA,One,1,\n';
  const result = context.previewPrices(csv);
  assert.deepEqual(JSON.parse(JSON.stringify(result.candidates)), {});
  assert.equal(result.duplicate, 1);
});

test('manual CD prices restore by their stable manual ID', () => {
  const id = 'manual-' + 'a'.repeat(32);
  context.byKey[id] = {};
  const csv = `Artist,Title,release_id,App Manual ID,Collection Buy Value €\nA,Manual,,${id},"7,50"\n`;
  assert.deepEqual(JSON.parse(JSON.stringify(context.previewPrices(csv).candidates)), { [id]: '7.50' });
  assert.equal(context.previewPrices(csv + `A,Manual,,${id},\n`).duplicate, 1);
});
