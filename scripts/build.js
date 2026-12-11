const { cpSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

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
  // Only strip comments and indentation from known sections without multiline string literals.
  const sections = [
    ['caches (credits, summaries, artist bios / ids)', 'CSV'],
    ['CSV', 'records'],
    ['records', 'edits made in this browser'],
    ['edits made in this browser', 'artist + label indexes'],
    ['artist + label indexes', 'state'],
    ['state', 'record detail'],
    ['record detail', 'artist spotlight'],
    ['artist spotlight', 'label spotlight'],
    ['label spotlight', 'Artists / Labels lists'],
    ['Artists / Labels lists', 'image helpers'],
    ['image helpers', 'Discogs artist photos + bios'],
    ['Discogs artist photos + bios', 'batch-job dialogs (covers, photos)'],
    ['batch-job dialogs (covers, photos)', 'Covers'],
    ['Covers', 'Save release information'],
    ['Save release information', 'Artist photos'],
    ['Artist photos', 'Add record'],
    ['Add record', 'events'],
    ['events', 'file:// banner']
  ];
  const marker = name => '  /* ---------- ' + name + ' ---------- */';
  const ranges = [
    ['  var DATA = {', '  /* ---------- name keys ----------'],
    ['  /* ---------- name keys ----------', marker('caches (credits, summaries, artist bios / ids)')]
  ]
    .concat(sections.map(([start, end]) => [marker(start), marker(end)]));
  for (const [startMarker, endMarker] of ranges) {
    const start = html.indexOf(startMarker);
    const end = html.indexOf(endMarker, start + 1);
    if (start < 0 || end < 0) continue;
    const section = html.slice(start, end);
    const withoutNameRegex = section.split("/[\\u2018\\u2019'`]/g").join('');
    if (withoutNameRegex.includes('`') || /\\\r?$/m.test(section)) continue;
    html = html.slice(0, start) + section.replace(/^ *(?!\/\/[^\r\n]*(?:\/\*|\*\/))\/\/[^\r\n]*\r?\n/gm, '').replace(/^ *(?!\/\* ---------- )\/\*[^*\r\n]*\*\/[ \t]*\r?\n/gm, '').replace(/^ +/gm, '') + html.slice(end);
  }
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
