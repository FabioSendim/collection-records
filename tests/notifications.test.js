const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');

const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
const code = html.slice(html.indexOf('  var noticeUndo ='), html.indexOf('  var storedQueue ='));

function app() {
  const timers = new Map(), elements = new Map();
  const body = { append(node) { node.parentElement = this; } };
  const context = {
    document: { body, querySelectorAll: () => [] },
    $: id => {
      if (!elements.has(id)) {
        const classes = new Set();
        elements.set(id, {
          hidden: true,
          classList: {
            contains: name => classes.has(name),
            toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); }
          }
        });
      }
      return elements.get(id);
    },
    setTimeout(callback, delay) { const id = {}; timers.set(id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); }
  };
  runInNewContext(code, context);
  return { context, timers };
}

test('save confirmations expire after four seconds and replacement cancels the old timer', () => {
  const { context, timers } = app();
  context.notify('Notes saved on this device.');
  assert.equal(context.$('notice').hidden, false);
  assert.equal([...timers.values()][0].delay, 4000);
  context.notify('Comments saved on this device.');
  assert.equal(timers.size, 1);
  [...timers.values()][0].callback();
  assert.equal(context.$('notice').hidden, true);
});

test('leaving a dialog clears confirmations but preserves errors and Undo', () => {
  const { context, timers } = app();
  context.notify('Saved');
  context.$('notice').parentElement = { tagName: 'DIALOG', open: false };
  context.moveNotice();
  assert.equal(context.$('notice').hidden, true);
  assert.equal(timers.size, 0);
  for (const [undo, error] of [[null, true], [() => {}, false]]) {
    context.notify('Needs attention', undo, error);
    context.$('notice').parentElement = { tagName: 'DIALOG', open: false };
    context.moveNotice();
    assert.equal(context.$('notice').hidden, false);
    assert.equal(timers.size, 0);
  }
});

test('play confirmations offer Undo for eight seconds and clear when leaving a record', () => {
  const { context, timers } = app();
  const undo = () => {};
  context.notify('Play logged', undo, false, true);
  assert.equal(context.noticeUndo, undo);
  assert.equal([...timers.values()][0].delay, 8000);
  [...timers.values()][0].callback();
  assert.equal(context.$('notice').hidden, true);
  assert.equal(context.noticeUndo, null);
  context.notify('Play logged', undo, false, true);
  context.$('notice').parentElement = { tagName: 'DIALOG', open: false };
  context.moveNotice();
  assert.equal(context.$('notice').hidden, true);
  assert.equal(timers.size, 0);
});

test('an error replacing a timed play confirmation stays visible', () => {
  const { context, timers } = app();
  context.notify('Play logged', () => {}, false, true);
  context.notify('Could not undo', () => {}, true);
  assert.equal(timers.size, 0);
  context.dismissConfirmation();
  assert.equal(context.$('notice').hidden, false);
});
