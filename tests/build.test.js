const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { Script, runInNewContext } = require('node:vm');
const { execFileSync } = require('node:child_process');
const { gzipSync } = require('node:zlib');
const { buildHostedHTML } = require('../scripts/build.js');

const sourcePath = join(__dirname, '..', 'index.html');
const source = readFileSync(sourcePath, 'utf8');

function block(html, name) {
  const start = '/*<DATA:' + name + '>*/';
  const end = '/*</DATA:' + name + '>*/';
  return html.slice(html.indexOf(start) + start.length, html.indexOf(end));
}

test('hosted build removes collection snapshots and images while preserving export placeholders', () => {
  const html = buildHostedHTML(source);
  assert.equal(block(html, 'META'), 'var DATA_META={"hostedShell":true};');
  assert.equal(block(html, 'CSV'), 'var CSV="";');
  assert.equal(block(html, 'EXTRA'), 'var EXTRA={};');
  assert.equal(block(html, 'COVERS'), 'var EMBEDDED_COVERS={};');
  assert.equal(block(html, 'PORTRAITS'), 'var EMBEDDED_PORTRAITS={};');
  assert.ok(Buffer.byteLength(html) < 557_000);
  assert.ok(gzipSync(html).length < 151_000);
  assert.ok(Buffer.byteLength(html) < Buffer.byteLength(source) / 10);
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    assert.doesNotThrow(() => new Script(match[1]));
  }
  assert.equal(readFileSync(sourcePath, 'utf8'), source);
});

test('hosted build rejects missing, duplicate and reversed data markers', () => {
  for (const name of ['META', 'CSV', 'EXTRA', 'COVERS', 'PORTRAITS']) {
    const start = '/*<DATA:' + name + '>*/';
    const end = '/*</DATA:' + name + '>*/';
    for (const invalid of [
      source.replace(start, ''),
      source.replace(end, ''),
      source + start,
      source + end,
      end + source.replace(end, '')
    ]) {
      assert.throws(() => buildHostedHTML(invalid), new RegExp(name + ' data block'));
    }
  }
});

test('hosted build strips a private wishlist embedded in backup metadata', () => {
  const backup = source.replace(block(source, 'META'), 'var DATA_META={"privateWishlist":[{"title":"private wishlist marker"}]};');
  assert.ok(!buildHostedHTML(backup).includes('private wishlist marker'));
});

test('hosted build preserves multiline strings when reducing script indentation', () => {
  const marker = '  /* ---------- state ---------- */';
  const fixture = source.replace(marker, marker + '\n  var buildTestText = `first\n    keep indentation\n  last`;');
  const html = buildHostedHTML(fixture);
  assert.ok(html.includes('`first\n    keep indentation\n  last`'));
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    assert.doesNotThrow(() => new Script(match[1]));
  }
});

test('hosted build removes standalone comments without changing quoted comment text', () => {
  const marker = '  /* ---------- state ---------- */';
  const fixture = source
    .replace(marker, marker + '\n  /* removable script comment */\n  var buildCommentText = "/* keep this */";')
    .replace('<style>', '<style>\n/* removable style comment */\n.build-comment::before{content:"/* keep this */"}');
  const html = buildHostedHTML(fixture);
  assert.ok(!html.includes('removable script comment'));
  assert.ok(!html.includes('removable style comment'));
  assert.match(html, /var buildCommentText\s*=\s*["']\/\* keep this \*\/["'];/);
  assert.ok(html.includes('content:"/* keep this */"'));
});

test('hosted script minification preserves JavaScript values and supports rebuilding older backups', () => {
  const blocks = ['META', 'CSV', 'EXTRA', 'COVERS', 'PORTRAITS']
    .map(name => `/*<DATA:${name}>*/placeholder/*</DATA:${name}>*/`).join('\n');
  const fixture = blocks + '\n<script>\n/* ---------- IndexedDB image cache ---------- */\n' +
    'globalThis.result = [`first\\n  second`, "/* keep */", "<\\/script>", /a\\/b/.test("a/b")];\n</script>';
  const built = buildHostedHTML(fixture);
  const rebuilt = buildHostedHTML(built);
  for (const html of [built, rebuilt]) {
    const script = html.match(/<script id="app-code">([\s\S]*?)<\/script>/);
    assert.ok(script);
    const context = {};
    runInNewContext(script[1], context);
    assert.deepEqual(Array.from(context.result), ['first\n  second', '/* keep */', '</script>', true]);
  }
});

test('hosted build rejects missing or duplicate application scripts', () => {
  assert.throws(() => buildHostedHTML(source.replace('<script id="app-code">', '<script id="wrong">')), /application script/);
  assert.throws(() => buildHostedHTML(source + '<script id="app-code"></script>'), /application script/);
});

test('hosted build strips private journal entries from backup metadata', () => {
  const backup = source.replace(block(source, 'META'), 'var DATA_META={"privateJournal":[{"title":"private journal marker"}]};');
  assert.ok(!buildHostedHTML(backup).includes('private journal marker'));
});

test('build includes the brand logo in the Netlify publish directory', () => {
  const root = join(__dirname, '..');
  execFileSync(process.execPath, [join(root, 'scripts', 'build.js')]);
  assert.deepEqual(
    readFileSync(join(root, 'dist', 'assets', 'the-crate-vinyl-logo.png')),
    readFileSync(join(root, 'assets', 'the-crate-vinyl-logo.png'))
  );
  assert.deepEqual(
    readFileSync(join(root, 'dist', 'assets', 'zxing-browser.min.js')),
    readFileSync(join(root, 'node_modules', '@zxing', 'browser', 'umd', 'zxing-browser.min.js'))
  );
  assert.deepEqual(
    readFileSync(join(root, 'dist', 'assets', 'zxing-browser-LICENSE.txt')),
    readFileSync(join(root, 'node_modules', '@zxing', 'browser', 'LICENSE'))
  );
});
