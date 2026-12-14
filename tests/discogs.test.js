const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');

const source = readFileSync(join(__dirname, '..', 'netlify', 'functions', 'discogs.js'), 'utf8');
const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
const formats = html.slice(html.indexOf('  function hasCdFormat('), html.indexOf('  function scoreLetter('));
const barcode = html.slice(html.indexOf('  function normalizedBarcode('), html.indexOf('  function stopBarcodeCamera('));

function proxy(token = 'test-token', logs = [], quotaError) {
  const requests = [];
  const context = {
    exports: {}, process: { env: { DISCOGS_TOKEN: token } }, URL, Buffer,
    require: name => {
      if (name === '../lib/server-limits.js') return {
        ...require('../netlify/lib/server-limits.js'),
        consumeQuota: async () => { if (quotaError) throw quotaError; }
      };
      assert.equal(name, '../lib/owner-auth.js');
      return { authorizeOwner: async () => null };
    },
    console: { info: (message) => logs.push(JSON.parse(message)) },
    fetch: async (url, options) => {
      requests.push({ url, options });
      return { status: 200, ok: true, headers: new Headers(), text: async () => '{"results":[]}' };
    }
  };
  runInNewContext(source, context);
  return { handler: context.exports.handler, requests, context };
}

test('Discogs quota denial prevents upstream work and supplies a retry time', async () => {
  const { handler, requests } = proxy('test-token', [], Object.assign(new Error('Daily quota reached'), { status: 429, retryAfter: 3600 }));
  const result = await handler({ queryStringParameters: { id: '123' } });
  assert.equal(result.statusCode, 429);
  assert.equal(result.headers['Retry-After'], '3600');
  assert.equal(requests.length, 0);
});

test('Discogs and image deadline failures return an explicit timeout', async () => {
  const { handler, context } = proxy();
  context.fetch = async (url, options) => {
    assert.ok(options.signal);
    throw new DOMException('Timed out', 'TimeoutError');
  };
  for (const query of [{ id: '123' }, { img: 'https://i.discogs.com/cover.jpg' }]) {
    const result = await handler({ queryStringParameters: query });
    assert.equal(result.statusCode, 504);
    assert.match(JSON.parse(result.body).error, /timed out/);
  }
});

test('Discogs function logs failed requests without request data', async () => {
  const logs = [];
  const { handler } = proxy('test-token', logs);
  const response = await handler({
    queryStringParameters: { id: 'not-an-id' },
    headers: { host: 'crate.test', origin: 'https://crate.test' }
  });
  assert.equal(response.statusCode, 400);
  assert.deepEqual(logs, [{
    event: 'netlify_function_complete',
    function: 'discogs',
    statusCode: 400,
    durationMs: logs[0].durationMs
  }]);
  assert.equal(Number.isFinite(logs[0].durationMs), true);
  assert.equal(JSON.stringify(logs[0]).includes('not-an-id'), false);
});

test('barcode proxy filters CD, SACD or vinyl releases, preserves leading zeroes and supports pagination', async () => {
  for (const format of [undefined, 'CD', 'SACD', 'Vinyl']) {
    const { handler, requests } = proxy();
    const query = { barcode: '0077774615225', page: '2' };
    if (format !== undefined) query.format = format;
    const response = await handler({ queryStringParameters: query });
    assert.equal(response.statusCode, 200);
    const url = new URL(requests[0].url);
    assert.equal(url.pathname, '/database/search');
    assert.equal(url.searchParams.get('type'), 'release');
    assert.equal(url.searchParams.get('format'), format || 'CD');
    assert.equal(url.searchParams.get('barcode'), '0077774615225');
    assert.equal(url.searchParams.get('page'), '2');
    assert.equal(url.searchParams.get('per_page'), '10');
    assert.equal(requests[0].options.headers.Authorization, 'Discogs token=test-token');
    assert.ok(!response.body.includes('test-token'));
  }
});

test('invalid barcode or page and missing token fail before calling Discogs', async () => {
  const { handler, requests } = proxy();
  for (const barcode of ['abc123456789', '12345', '123456789012345', '123456789012&format=Vinyl']) {
    assert.equal((await handler({ queryStringParameters: { barcode } })).statusCode, 400);
  }
  for (const page of ['0', '-1', '1.5', '1001', '2&format=Vinyl']) {
    assert.equal((await handler({ queryStringParameters: { barcode: '4006381333931', page } })).statusCode, 400);
  }
  for (const format of ['', 'LP', 'Cassette', 'Vinyl&format=CD']) {
    assert.equal((await handler({ queryStringParameters: { barcode: '4006381333931', format } })).statusCode, 400);
  }
  assert.equal(requests.length, 0);
  const anonymous = proxy('');
  assert.equal((await anonymous.handler({ queryStringParameters: { barcode: '4006381333931' } })).statusCode, 401);
  assert.equal(anonymous.requests.length, 0);
});

test('album search validates and encodes artist and title', async () => {
  const { handler, requests } = proxy();
  assert.equal((await handler({ queryStringParameters: { release_artist: 'A & B', release_title: 'Album / One' } })).statusCode, 200);
  const url = new URL(requests[0].url);
  assert.equal(url.searchParams.get('type'), 'master');
  assert.equal(url.searchParams.get('artist'), 'A & B');
  assert.equal(url.searchParams.get('release_title'), 'Album / One');
  assert.equal((await handler({ queryStringParameters: { release_artist: ' ', release_title: 'Album' } })).statusCode, 400);
  assert.equal((await proxy('').handler({ queryStringParameters: { release_artist: 'A', release_title: 'B' } })).statusCode, 401);
  assert.equal(requests.length, 1);
});

test('hybrid and single-layer SACDs belong in the CD catalogue', () => {
  const context = {};
  runInNewContext(formats, context);
  for (const format of ['SACD, Hybrid, Multichannel, Stereo', '2xSACD, Hybrid, Album', 'Box Set, SACD, Hybrid', 'SACD, Stereo', 'SACD, Single Layer', 'SACD + CD', 'SACD, Stereo, Album, Reissue, Remastered']) {
    assert.equal(context.isCdFormat(format), true, format);
    assert.equal(context.hasCdFormat(format), true, format);
    assert.equal(context.fmtGroup(format), 'CD', format);
  }
  for (const format of ['CD-ROM, Hybrid', 'LP, Hybrid', 'Not SACD', 'SHM-SACD']) {
    assert.equal(context.isCdFormat(format), false, format);
    assert.equal(context.hasCdFormat(format), false, format);
  }
  assert.equal(context.isCdFormat('Vinyl, SACD, LP, Hybrid'), false);
  assert.equal(context.hasCdFormat('Vinyl, SACD, LP, Hybrid'), true);
  assert.equal(context.isCdFormat('Vinyl, LP, SACD'), false);
  assert.equal(context.hasCdFormat('Vinyl, LP, SACD'), true);
});

test('CD classification uses the main medium, including multi-disc and CD-R releases', () => {
  const context = {};
  runInNewContext(formats + barcode, context);
  for (const format of ['CD, Album', '2xCD, Compilation', 'Box Set, 5xCD', 'CD + DVD', 'CD + Vinyl', 'All Media; CD; Album', 'CD-R, Album']) {
    assert.equal(context.isCdFormat(format), true, format);
    assert.equal(context.fmtGroup(format), 'CD', format);
  }
  for (const format of ['LP', 'LP + CD', 'Vinyl, LP, Album, CD', 'Box Set, 2xLP, CD', '2xLP, Album', 'DVD + CD', 'CD-ROM', 'Not CD', '']) {
    assert.equal(context.isCdFormat(format), false, format);
  }
  assert.equal(context.fmtGroup('LP, Stereo'), 'LP');
  assert.equal(context.fmtGroup('2xLP, Stereo'), '2xLP');
  assert.equal(context.fmtGroup('LP + CD'), 'LP');
  for (const format of ['LP + CD', '2x12", Album + CD', 'Box + DVD-V + Blu-ray + 2xCD + LP', 'CD + DVD', 'Box Set, 5xCD']) {
    assert.equal(context.hasCdFormat(format), true, format);
  }
  for (const format of ['LP', 'CD-ROM', 'Not CD']) {
    assert.equal(context.hasCdFormat(format), false, format);
  }
  for (const format of ['Vinyl, LP, Album', '2xLP', 'Box Set + 2xLP + CD', '7", Single', '2x12", Album', 'CD + Vinyl']) {
    assert.equal(context.hasVinylFormat(format), true, format);
  }
  for (const format of ['CD', 'DVD', 'Cassette', 'Not Vinyl', 'Vinyl rip', 'Shellac', '']) {
    assert.equal(context.hasVinylFormat(format), false, format);
  }
  context.state = { view: 'grid' };
  assert.equal(context.isCdCatalogue({ f: 'LP + CD' }), false);
  context.state.view = 'cd';
  assert.equal(context.isCdCatalogue({ f: 'LP + CD' }), true);
  assert.equal(context.isCdCatalogue({ f: 'LP' }), false);
  assert.equal(context.normalizedBarcode('0 07777-4615225'), '0077774615225');
  assert.equal(context.normalizedBarcode('4006381333931'), '4006381333931');
  assert.equal(context.normalizedBarcode('abc4006381333931'), '');
});
