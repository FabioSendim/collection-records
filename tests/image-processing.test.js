const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');

const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
const imageCode = html.slice(html.indexOf('  async function downscale('), html.indexOf('  async function imageToDataURL('));
const coverCode = html.slice(html.indexOf('  function discogsPrimaryCover('), html.indexOf('  function selectCoverChoice('));

test('image downscaling bounds both dimensions for mobile-friendly artwork', async () => {
  let drawn;
  const context = {
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} },
    Image: class {
      naturalWidth = 1000;
      naturalHeight = 2000;
      set src(value) { assert.equal(value, 'blob:test'); this.onload(); }
    },
    document: {
      createElement: () => ({
        getContext: () => ({ drawImage: (...args) => { drawn = args; } }),
        toDataURL: (type, quality) => type + ';quality=' + quality
      })
    }
  };
  runInNewContext(imageCode, context);
  assert.equal(await context.downscale({}, 400, 0.78), 'image/jpeg;quality=0.78');
  assert.deepEqual(drawn.slice(3), [200, 400]);
});

test('default cover prefers the release cover, then the primary full image', () => {
  const context = {};
  runInNewContext(coverCode, context);
  const images = [{ type: 'secondary', uri: 'back' }, { type: 'primary', uri: 'front' }];
  assert.equal(context.discogsPrimaryCover({ cover_image: 'cover', images, thumb: 'small' }), 'cover');
  assert.equal(context.discogsPrimaryCover({ images, thumb: 'small' }), 'front');
  assert.equal(context.discogsPrimaryCover({ images: [{ uri: 'first' }], thumb: 'small' }), 'first');
  assert.equal(context.discogsPrimaryCover({ images: null, thumb: 'small' }), 'small');
  assert.equal(context.discogsPrimaryCover({}), '');
});
