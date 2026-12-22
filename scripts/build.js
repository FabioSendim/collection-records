const { cpSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { transformSync } = require('esbuild');

function buildHostedHTML(html) {
  const blocks = {
    META: 'var DATA_META={"hostedShell":true};',
    CSV: 'var CSV="";',
    EXTRA: 'var EXTRA={};',
    COVERS: 'var EMBEDDED_COVERS={};',
    PORTRAITS: 'var EMBEDDED_PORTRAITS={};'
  };
  for (const [name, replacement] of Object.entries(blocks)) {
    const start = '/*<DATA:' + name + '>*/';
    const end = '/*</DATA:' + name + '>*/';
    const first = html.indexOf(start);
    const last = html.indexOf(end);
    if (first < 0 || last < first + start.length ||
        html.indexOf(start, first + start.length) !== -1 || html.indexOf(end, last + end.length) !== -1) {
      throw new Error('Missing, duplicate or invalid ' + name + ' data block.');
    }
    html = html.slice(0, first + start.length) + replacement + html.slice(last);
  }
  const appScripts = [...html.matchAll(/<script id="app-code">|<script>\s*\/\* ---------- IndexedDB image cache ---------- \*\//g)];
  if (appScripts.length !== 1) throw new Error('Missing or duplicate application script.');
  const start = appScripts[0].index;
  const contentStart = html.indexOf('>', start) + 1;
  const end = html.indexOf('</script>', contentStart);
  if (end < 0) throw new Error('Missing application script closing tag.');
  const script = transformSync(html.slice(contentStart, end), {
    loader: 'js', minifyWhitespace: true, charset: 'utf8', legalComments: 'inline'
  }).code;
  html = html.slice(0, start) + '<script id="app-code">' + script + html.slice(end);
  html = html.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (match, open, css, close) =>
    /\\\r?$/m.test(css) ? match : open + css.replace(/^ *\/\*[^*\r\n]*\*\/[ \t]*\r?\n/gm, '').replace(/^ +/gm, '') + close
  );
  html = html.replace(/<svg viewBox="0 0 560 300"[\s\S]*?<\/svg>/, svg => {
    const withoutSingleLineText = svg.replace(/<text\b[^>]*>[^\r\n]*?<\/text>/gi, '');
    if (/<(?:text|foreignObject|script|style)\b|xml:space/i.test(withoutSingleLineText)) return svg;
    return svg.replace(/^ +(?=<)/gm, '');
  });
  return html;
}

if (require.main === module) {
  const root = join(__dirname, '..');
  const html = buildHostedHTML(readFileSync(join(root, 'index.html'), 'utf8'));
  mkdirSync(join(root, 'dist'), { recursive: true });
  writeFileSync(join(root, 'dist', 'index.html'), html);
  cpSync(join(root, 'assets'), join(root, 'dist', 'assets'), { recursive: true });
  cpSync(join(root, 'node_modules', '@zxing', 'browser', 'umd', 'zxing-browser.min.js'),
    join(root, 'dist', 'assets', 'zxing-browser.min.js'));
  cpSync(join(root, 'node_modules', '@zxing', 'browser', 'LICENSE'),
    join(root, 'dist', 'assets', 'zxing-browser-LICENSE.txt'));
  cpSync(join(root, 'node_modules', '@zxing', 'library', 'LICENSE'),
    join(root, 'dist', 'assets', 'zxing-library-LICENSE.txt'));
  cpSync(join(root, 'node_modules', 'ts-custom-error', 'LICENSE'),
    join(root, 'dist', 'assets', 'ts-custom-error-LICENSE.txt'));
  console.log('Built hosted app shell: ' + Buffer.byteLength(html) + ' bytes.');
}

module.exports = { buildHostedHTML };
