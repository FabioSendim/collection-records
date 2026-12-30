const { test, expect } = require('@playwright/test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');

const CLOUD_ORIGIN = 'https://jrrhnegaokissvkrkted.supabase.co';
const IMAGE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const HASH = 'a'.repeat(64);
const PORTRAIT_HASH = 'b'.repeat(64);
const CSV = 'Artist,Title,release_id,CollectionFolder,Collection Revision Notes,Jazz Style Override\n' +
  'Cloud Test Artist,Cloud Test Album,999123,Jazz,Cloud listening note,"[""modal""]"\n';
const EXTRA = {
  credits: { '999123': { comp: 'Cloud composer', pers: [{ n: 'Cloud Test Artist', r: 'piano' }], trk: ['Cloud track'], styles: ['Modal'] } },
  summaries: { '999123': { text: 'Cloud album background', src: 'discogs' } },
  bios: { 'cloud test artist': { text: 'Cloud artist biography', src: 'discogs' } },
  dgArtists: {}
};

test.beforeEach(async ({ page }) => {
  await page.route('https://fonts.googleapis.com/**', route => route.abort());
  await page.route('https://fonts.gstatic.com/**', route => route.abort());
});

function collectionPayload() {
  return {
    CSV, META: { bakedAt: '2026-01-01T00:00:00.000Z' }, EXTRA,
    COVERS: { '999123': HASH }, PORTRAITS: { 'cloud test artist': PORTRAIT_HASH }
  };
}

async function mockCloud(page, { status = 200, published = true, payload = collectionPayload(), assetGate, onAssets, owner = true, seedSession = true, onSave, onCollectionRequest, allowAssetRehash = false, prices = {}, onPriceSave, priceLoadFailure = false, priceSaveFailure, priceSaveGate, wishlistState = { version: 0, items: [] }, wishlistLoadFailure = false, wishlistSaveFailure = false, favouritesState = { version: 0, items: [] }, favouritesLoadFailure = false, favouritesSaveFailure = false, journalState = { version: 0, items: [] }, journalLoadFailure = false, journalSaveFailure = false, journalSaveGate, onJournalRequest, backups = [] } = {}) {
  if (owner && seedSession) await seedOwner(page);
  const assets = new Map();
  let version = published ? 1 : 0;
  let serverPayload = payload;
  let priceVersion = 0;
  await page.route(CLOUD_ORIGIN + '/**', async route => {
    const url = new URL(route.request().url());
    let body;
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({
        status: 204,
        headers: {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'GET, POST, OPTIONS',
          'access-control-allow-headers': 'apikey, content-type, authorization'
        }
      });
      return;
    }
    if (url.pathname === '/rest/v1/collection_state') {
      body = status !== 200 ? { message: 'Test cloud outage' } : [{
        version,
        payload: published ? serverPayload : null
      }];
    } else if (url.pathname === '/rest/v1/collection_assets') {
      if (route.request().method() === 'POST') {
        const asset = route.request().postDataJSON();
        assets.set(asset.hash, asset.content);
        body = [];
      } else {
        const hashes = url.searchParams.get('hash').slice(4, -1).split(',');
        if (onAssets) onAssets(hashes);
        if (assetGate && await assetGate(hashes, route) === false) return;
        body = hashes.map(hash => ({ hash, content: assets.get(hash) || IMAGE }));
      }
    } else if (owner && url.pathname === '/rest/v1/collection_prices') {
      if (priceLoadFailure) {
        await route.fulfill({ status: 500, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify({ message: 'Price storage unavailable' }) });
        return;
      }
      body = [{ version: priceVersion, prices }];
    } else if (owner && url.pathname === '/rest/v1/rpc/save_collection_prices') {
      const request = route.request().postDataJSON();
      expect(request.expected_version).toBe(priceVersion);
      if (priceSaveFailure && priceSaveFailure()) {
        await route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify({ message: 'Price storage unavailable' }) });
        return;
      }
      if (priceSaveGate) await priceSaveGate();
      prices = request.new_prices;
      if (onPriceSave) onPriceSave(prices);
      body = { version: ++priceVersion, prices };
    } else if (owner && url.pathname === '/rest/v1/collection_favourites') {
      if (favouritesLoadFailure) {
        await route.fulfill({ status: 500, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify({ message: 'Favourites storage unavailable' }) });
        return;
      }
      body = [favouritesState];
    } else if (owner && url.pathname === '/rest/v1/rpc/save_collection_favourites') {
      const request = route.request().postDataJSON();
      if (favouritesSaveFailure || request.expected_version !== favouritesState.version) {
        await route.fulfill({ status: 409, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify({ code: '40001', message: 'Favourites changed on another device.' }) });
        return;
      }
      favouritesState.items = request.new_items;
      favouritesState.version++;
      body = favouritesState;
    } else if (owner && url.pathname === '/rest/v1/collection_journal') {
      if (onJournalRequest) onJournalRequest('read');
      if (journalLoadFailure) {
        await route.fulfill({ status: 500, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify({ message: 'Journal storage unavailable' }) });
        return;
      }
      body = [journalState];
    } else if (owner && url.pathname === '/rest/v1/rpc/journal_page') {
      if (onJournalRequest) onJournalRequest('read');
      const request = route.request().postDataJSON();
      const fold = text => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      const matches = journalState.items.filter(entry => fold(entry.artist + ' ' + entry.title).includes(fold(request.search_text)))
        .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
      body = { version: journalState.version, total: journalState.items.length, match_count: matches.length,
        month_count: journalState.items.filter(entry => entry.at >= request.month_start && entry.at < request.month_end).length,
        items: matches.slice(request.page_number * request.page_size, (request.page_number + 1) * request.page_size) };
    } else if (owner && url.pathname === '/rest/v1/rpc/export_collection_journal') {
      if (journalLoadFailure) {
        await route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: '{"message":"Journal storage unavailable"}' });
        return;
      }
      body = journalState;
    } else if (owner && url.pathname === '/rest/v1/collection_journal_entries') {
      const ids = url.searchParams.get('id').slice(4, -1).split(',');
      body = journalState.items.filter(entry => ids.includes(entry.id)).map(entry => ({ entry }));
    } else if (owner && url.pathname === '/rest/v1/rpc/clear_collection_journal') {
      if (onJournalRequest) onJournalRequest('clear');
      const request = route.request().postDataJSON();
      if (request.expected_version !== journalState.version) {
        await route.fulfill({ status: 409, headers: { 'access-control-allow-origin': '*' }, body: '{"code":"40001","message":"Journal changed"}' }); return;
      }
      journalState.items = [];
      body = { version: ++journalState.version };
    } else if (owner && url.pathname === '/rest/v1/rpc/change_collection_journal') {
      const request = route.request().postDataJSON();
      if (request.expected_version !== journalState.version) {
        await route.fulfill({ status: 409, headers: { 'access-control-allow-origin': '*' }, body: '{"code":"40001","message":"Journal changed"}' }); return;
      }
      journalState.items = journalState.items.filter(entry => !request.removed.includes(entry.id));
      for (const entry of request.added) if (!journalState.items.some(value => value.id === entry.id)) journalState.items.push(entry);
      body = { version: ++journalState.version };
    } else if (owner && url.pathname === '/rest/v1/rpc/save_collection_journal') {
      if (onJournalRequest) onJournalRequest('save');
      const request = route.request().postDataJSON();
      if (journalSaveGate) await journalSaveGate();
      if (journalSaveFailure === 'afterCommit') {
        journalState.items = request.new_items;
        journalState.version++;
        await route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify({ message: 'Response lost' }) });
        return;
      }
      if (journalSaveFailure || request.expected_version !== journalState.version) {
        const conflict = !journalSaveFailure;
        await route.fulfill({ status: conflict ? 409 : 503, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify({ code: conflict ? '40001' : 'error', message: conflict ? 'Journal changed on another device.' : 'Journal storage unavailable' }) });
        return;
      }
      journalState.items = request.new_items;
      journalState.version++;
      body = journalState;
    } else if (owner && url.pathname === '/rest/v1/collection_wishlist') {
      if (wishlistLoadFailure) {
        await route.fulfill({ status: 500, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify({ message: 'Wishlist storage unavailable' }) });
        return;
      }
      body = [wishlistState];
    } else if (owner && url.pathname === '/rest/v1/rpc/save_collection_wishlist') {
      const request = route.request().postDataJSON();
      if (wishlistSaveFailure === 'afterCommit') {
        wishlistState.items = request.new_items;
        wishlistState.version++;
        await route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify({ message: 'Response lost' }) });
        return;
      }
      if (wishlistSaveFailure || request.expected_version !== wishlistState.version) {
        const conflict = !wishlistSaveFailure;
        await route.fulfill({
          status: conflict ? 409 : 503,
          headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
          body: JSON.stringify({ code: conflict ? '40001' : 'error', message: conflict ? 'Wishlist changed on another device.' : 'Wishlist storage unavailable' })
        });
        return;
      }
      wishlistState.items = request.new_items;
      wishlistState.version++;
      body = wishlistState;
    } else if (owner && url.pathname === '/rest/v1/collection_backups') {
      body = url.searchParams.has('id') ? backups.filter(backup => String(backup.id) === url.searchParams.get('id').slice(3)) : backups;
    } else if (owner && url.pathname === '/rest/v1/rpc/restore_collection_backup') {
      const request = route.request().postDataJSON(), backup = backups.find(backup => backup.id === request.backup_id);
      expect(request.expected_versions).toEqual({ collection: version, prices: priceVersion,
        wishlist: wishlistState.version, favourites: favouritesState.version, journal: journalState.version });
      serverPayload = backup.snapshot.collection;
      prices = backup.snapshot.prices; priceVersion++;
      for (const [name, state] of Object.entries({ wishlist: wishlistState, favourites: favouritesState, journal: journalState })) {
        state.items = backup.snapshot[name]; state.version++;
      }
      body = { version: ++version };
    } else if (owner && url.pathname === '/auth/v1/token') {
      body = {
        user: { id: 'e585fe35-5450-4588-b33a-0098fbf93415' },
        access_token: 'test-access', refresh_token: 'test-refresh', expires_in: 3600
      };
    } else if (owner && url.pathname === '/auth/v1/logout') {
      body = {};
    } else if (owner && url.pathname === '/auth/v1/user') {
      body = { id: 'e585fe35-5450-4588-b33a-0098fbf93415' };
    } else if (owner && ['/rest/v1/rpc/save_collection', '/rest/v1/rpc/save_collection_delta', '/rest/v1/rpc/restore_collection', '/rest/v1/rpc/save_collection_play', '/rest/v1/rpc/save_collection_play_delta'].includes(url.pathname)) {
      const request = route.request().postDataJSON();
      expect(request.expected_version).toBe(version);
      if (onCollectionRequest) onCollectionRequest(url.pathname, route.request().postData());
      let saved = request.new_payload;
      if (url.pathname.includes('/save_collection_play')) {
        if (journalSaveGate) await journalSaveGate();
        if (journalSaveFailure && journalSaveFailure !== 'afterCommit') {
          await route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: '{"message":"Atomic play save unavailable"}' }); return;
        }
        const operation = request.play_operation;
        if (operation.remove) journalState.items = journalState.items.filter(entry => entry.id !== operation.remove);
        if (operation.add) journalState.items.push(operation.add);
        if (operation.add || operation.remove) journalState.version++;
      }
      if (url.pathname.endsWith('/restore_collection')) {
        const restoredPrices = request.private_restore.prices;
        if (restoredPrices && (restoredPrices.expected_version !== priceVersion || (priceSaveFailure && priceSaveFailure()))) {
          await route.fulfill({ status: 409, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
            body: JSON.stringify({ code: '40001', message: 'Prices changed on another device.' }) });
          return;
        }
        for (const [name, value] of Object.entries(request.private_restore)) {
          if (name === 'prices') continue;
          const state = { wishlist: wishlistState, favourites: favouritesState, journal: journalState }[name];
          expect(value.expected_version).toBe(state.version);
          state.items = value.items;
          state.version++;
        }
        if (restoredPrices) {
          prices = restoredPrices.prices; priceVersion++;
          if (onPriceSave) onPriceSave(prices);
        }
      }
      if (url.pathname.endsWith('_delta')) {
        const extra = structuredClone(serverPayload.EXTRA);
        for (const [kind, change] of Object.entries(request.extra_changes)) {
          if (change === null) delete extra[kind];
          else {
            extra[kind] ||= {};
            for (const key of change.remove) delete extra[kind][key];
            Object.assign(extra[kind], change.set);
          }
        }
        saved = { ...request.new_fields, EXTRA: extra };
      }
      if (!allowAssetRehash) {
        expect(saved.COVERS).toEqual(expect.objectContaining(payload.COVERS));
        expect(saved.PORTRAITS).toEqual(expect.objectContaining(payload.PORTRAITS));
      }
      serverPayload = saved;
      if (onSave) onSave(saved);
      body = { version: ++version };
      if (url.pathname.includes('/save_collection_play') && journalSaveFailure === 'afterCommit') {
        await route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
          body: '{"message":"Response lost"}' }); return;
      }
    } else {
      await route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: '' });
      return;
    }
    await route.fulfill({
      status: url.pathname.startsWith('/auth/') ? 200 : status,
      headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
  });
}

async function seedLegacyData(page) {
  await page.addInitScript(() => {
    localStorage.setItem('rcImportedCSV', 'Artist,Title,release_id,CollectionFolder\nOld Local Artist,Stale Local Album,999124,Jazz\n');
    localStorage.setItem('rcImportedAt', '2099-01-01T00:00:00.000Z');
  });
}

async function seedOwner(page) {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('test-owner-seeded')) return;
    sessionStorage.setItem('test-owner-seeded', 'true');
    sessionStorage.setItem('collection-owner-session', JSON.stringify({
      user: { id: 'e585fe35-5450-4588-b33a-0098fbf93415' },
      access_token: 'test-access', refresh_token: 'test-refresh', expires_at: 9999999999
    }));
  });
}

async function openBrowseControls(page) {
  await expect(page.locator('.bar')).toBeVisible();
  const options = page.locator('#browse-options');
  if (await options.isVisible() && !await options.evaluate(node => node.open)) {
    await options.locator('summary').click();
  }
}

test('desktop header displays live collection statistics in one strip', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockCloud(page);
  await page.goto('/hosted.html');
  await expect(page.locator('#record-count')).toHaveText('1');
  await expect(page.locator('#cd-count')).toHaveText('0');
  await expect(page.locator('#stats li')).toHaveCount(5);
  const positions = await page.locator('.stats-strip .media-totals > div, .stats-strip li').evaluateAll(items =>
    items.map(item => {
      const rect = item.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
    })
  );
  expect(positions).toHaveLength(7);
  for (let i = 1; i < positions.length; i++) {
    expect(positions[i].left).toBeGreaterThanOrEqual(positions[i - 1].right);
    expect(positions[i].top).toBeLessThan(positions[0].bottom);
    expect(positions[i].bottom).toBeGreaterThan(positions[0].top);
  }
});

test('classic collection header remains usable even with a saved modern preference', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('rcAppearance_v1', 'modern'));
  await mockCloud(page);
  await page.goto('/hosted.html');
  await expect(page.locator('#record-count')).toHaveText('1');
  await expect(page.locator('#cd-count')).toHaveText('0');
  await expect(page.locator('.record-shop-shelf')).toBeVisible();
  await expect(page.locator('#appearance-switch')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.record-shop-shelf')).toBeVisible();
  for (const width of [1280, 700, 320]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await expect(page.getByRole('heading', { name: 'The Crate' })).toBeVisible();
    await expect(page.locator('#theme')).toBeVisible();
    await expect(page.locator('#record-count')).toBeVisible();
    await expect(page.locator('#cd-count')).toBeVisible();
    if (width === 320) {
      expect((await page.locator('.record-shop').boundingBox()).height).toBeLessThanOrEqual(220);
    }
  }
  await page.locator('#theme').click();
  await page.locator('#theme').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('#record-count')).toHaveText('1');
});

test('mobile shelf illustration does not overlap the collection tagline', async ({ page }) => {
  await mockCloud(page);
  await page.goto('/hosted.html');
  for (const width of [320, 360, 390, 420, 480, 600]) {
    await page.setViewportSize({ width, height: 800 });
    const shelf = await page.locator('.record-shop-shelf').boundingBox();
    const tagline = await page.locator('.record-shop-tagline').boundingBox();
    expect(shelf.y + shelf.height + 1, `shelf clearance at ${width}px`).toBeLessThanOrEqual(tagline.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test.describe('daily music fact', () => {
  test.use({ timezoneId: 'Europe/Lisbon' });

  test('changes at local midnight and survives reloads', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-03-28T23:59:50Z') });
    await mockCloud(page);
    await page.goto('/hosted.html');
    await expect(page.locator('#out .tile')).toHaveCount(1);
    const toggle = page.locator('#fact-toggle');
    await expect(page.locator('#daily-fact-panel')).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#daily-fact-panel')).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await toggle.click();
    await expect(page.locator('#daily-fact-panel')).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const fact = page.locator('#daily-fact');
    const first = await fact.textContent();
    await expect(page.locator('#daily-fact-source')).toHaveAttribute('href', /^https:\/\//);
    await page.reload();
    await expect(fact).toHaveText(first);
    await page.clock.fastForward('00:00:15');
    await expect(fact).not.toHaveText(first);
    const second = await fact.textContent();
    await page.reload();
    await expect(fact).toHaveText(second);
    await page.clock.fastForward('23:00:00');
    await expect(fact).not.toHaveText(second);
    await page.setViewportSize({ width: 320, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await toggle.click();
    await expect(page.locator('#daily-fact-source')).toBeVisible();
  });

  test('shows a fact in the standalone file while offline', async ({ page }) => {
    await page.context().setOffline(true);
    await page.goto(pathToFileURL(join(__dirname, '..', '..', 'index.html')).href);
    await expect(page.locator('#daily-fact-panel')).toBeHidden();
    await page.locator('#fact-toggle').click();
    await expect(page.locator('#daily-fact-source')).toBeVisible();
    await expect(page.locator('#daily-fact')).not.toHaveText('Rediscover an old favourite, or find something new to fall in love with.');
  });

  test('keeps the banner compact and its source visible on desktop and mobile', async ({ page }) => {
    await mockCloud(page);
    await page.goto('/hosted.html');
    await page.locator('#fact-toggle').click();
    await expect(page.locator('#daily-fact-source')).toBeVisible();
    await page.locator('#daily-fact').evaluate(el => {
      el.textContent = 'The first Columbia LP featured Nathan Milstein playing Mendelssohn’s Violin Concerto with the New York Philharmonic.';
    });
    for (const [width, maxHeight] of [[1280, 200], [320, 185]]) {
      await page.setViewportSize({ width, height: 800 });
      const banner = await page.locator('.daily-fact-panel').boundingBox();
      expect(banner.height).toBeLessThanOrEqual(maxHeight);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await expect(page.locator('#daily-fact-source')).toBeVisible();
    }
    await page.locator('#theme').click();
    await page.locator('#theme').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.locator('.daily-fact-panel')).toBeVisible();
  });
});

test('listening home suggests distinct records and queues them without leaving the collection', async ({ page }) => {
  await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
  const payload = {
    CSV: 'Artist,Title,release_id,Format,Date Added,Collection # of Auditions\n' +
      'Artist,New record,991501,LP,2026-03-01,5\n' +
      'Artist,Favourite record,991502,LP,2026-02-01,4\n' +
      'Artist,Quiet record,991503,LP,2026-01-01,1\n' +
      'Artist,CD only,991504,CD,2026-04-01,0\n',
    META: {}, EXTRA: {}, COVERS: {}, PORTRAITS: {}
  };
  await mockCloud(page, { payload, favouritesState: { version: 0, items: ['id:991502', 'id:991504'] } });
  await page.goto('/hosted.html');
  const home = page.locator('#listening-home');
  await expect(home).toBeVisible();
  const cards = home.locator('.listening-pick');
  await expect(home).not.toHaveAttribute('open');
  await expect(cards.first()).toBeHidden();
  await home.locator('summary').focus();
  await home.locator('summary').press('Enter');
  await expect(home).toHaveAttribute('open');
  await home.locator('summary').press('Space');
  await expect(home).not.toHaveAttribute('open');
  await expect(cards.first()).toBeHidden();
  await home.locator('summary').click();
  await expect(cards.nth(0)).toContainText('New record');
  await expect(cards.nth(1)).toContainText('Favourite record');
  await expect(cards.nth(2)).toContainText('Quiet record');
  await expect(cards.nth(2)).toContainText('1 play');
  await expect(home).not.toContainText('CD only');

  const queue = cards.nth(2).locator('[data-listening-queue]');
  await queue.click();
  await expect(queue).toHaveText('In Play next');
  await expect(queue).toHaveAttribute('aria-disabled', 'true');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('rcQueue_v1')))).toEqual(['id:991503']);
  await page.locator('#collection-tools summary').click();
  const [backup] = await Promise.all([page.waitForEvent('download'), page.locator('#save-html-to-btn').click()]);
  const html = readFileSync(await backup.path(), 'utf8');
  expect(html).toMatch(/id="listening-home"[^>]*hidden/);
  expect(html.match(/<details class="listening-home"[^>]*>/)[0]).not.toMatch(/\sopen(?:[=>\s])/);
  expect(html).toContain('id="listening-home-picks"></div>');
  await page.locator('#collection-tools summary').click();
  await cards.nth(2).locator('[data-listening-open]').click();
  await expect(page.locator('#dlg')).toHaveAttribute('data-key', 'id:991503');
  await page.locator('#dlg .x').click();
  await page.reload();
  await expect(home).not.toHaveAttribute('open');
  await home.locator('summary').click();
  await expect(home.locator('[data-listening-queue="id:991503"]')).toHaveText('In Play next');
  await page.locator('#browse-options > summary').click();
  await page.locator('#queue-btn').click();
  await page.locator('#queue-list [data-queue-action="remove"]').click();
  await page.locator('#queue-close').click();
  await expect(home.locator('[data-listening-queue="id:991503"]')).toHaveText('Play next');
  await home.locator('[data-listening-open="id:991502"]').click();
  await page.locator('#dlg [data-detail-favourite]').click();
  await page.locator('#dlg .x').click();
  await expect(home.locator('#listening-home-title')).toBeFocused();
  await expect(cards.nth(1)).toContainText('Favourite another record');
  await page.locator('#q').fill('Quiet');
  await expect(home).toBeHidden();
  await page.locator('#q').fill('');
  await expect(home).toBeVisible();
  await page.locator('#vcd').click();
  await expect(home).toBeHidden();
  await page.locator('#vgrid').click();
  await page.setViewportSize({ width: 320, height: 800 });
  await expect(home).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('listening home handles an empty collection and fits a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await mockCloud(page, { published: false });
  await page.goto('/hosted.html');
  await expect(page.locator('#listening-home')).toBeVisible();
  await expect(page.locator('#listening-home')).not.toHaveAttribute('open');
  await page.locator('#listening-home summary').click();
  await expect(page.locator('#listening-home .listening-pick').first()).toBeVisible();
  await expect(page.locator('#listening-home')).toContainText('Add a record');
  await expect(page.locator('#listening-home [data-listening-queue]')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('favourites follow the selected format and return to it', async ({ page }) => {
  const favouritesState = { version: 0, items: ['id:991501', 'id:991502', 'id:991503'] };
  const payload = {
    CSV: 'Artist,Title,release_id,Format\nFavourite Artist,Record,991501,LP\nFavourite Artist,Disc,991502,CD\nFavourite Artist,Bonus,991503,LP + CD\n',
    META: {}, EXTRA: {}, COVERS: {}, PORTRAITS: {}
  };
  await seedOwner(page);
  await mockCloud(page, { owner: true, payload, favouritesState });
  await page.goto('/hosted.html');
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.locator('#vgrid').click();
    await page.locator('#vfavourites').click();
    await expect(page.locator('#vfavourites')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#out')).toContainText('Favourite records');
    await expect(page.locator('#out .tile')).toHaveCount(2);
    await expect(page.locator('#out')).toContainText('Record');
    await expect(page.locator('#out .ttl').filter({ hasText: /^Disc$/ })).toHaveCount(0);
    await page.locator('#vfavourites').click();
    await expect(page.locator('#vgrid')).toHaveAttribute('aria-pressed', 'true');

    await page.locator('#vcd').click();
    await page.locator('#vfavourites').click();
    await expect(page.locator('#vfavourites')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#out')).toContainText('Favourite CDs');
    await expect(page.locator('#out .tile')).toHaveCount(2);
    await expect(page.locator('#out')).toContainText('Disc');
    await expect(page.locator('#out .ttl').filter({ hasText: /^Record$/ })).toHaveCount(0);
    await expect(page.locator('#out .cd-item')).toHaveCount(2);
    await page.locator('#out .cd-item').filter({ hasText: 'Bonus' }).click();
    await expect(page.locator('#dlg')).toContainText('CD · also in Records');
    await page.locator('#dlg .x').click();
    await expect(page).toHaveURL(/view=favourites&media=cd/);
    await page.reload();
    await expect(page.locator('#out')).toContainText('Favourite CDs');
    await page.locator('#vfavourites').click();
    await expect(page.locator('#vfavourites')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#vcd')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#out .cd-item')).toHaveCount(2);
  }
  await page.goto('/hosted.html#view=favourites');
  await expect(page.locator('#vfavourites')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#out')).toContainText('Favourite records');
  await page.locator('#vfavourites').click();
  await expect(page.locator('#vgrid')).toHaveAttribute('aria-pressed', 'true');
  await expect(page).not.toHaveURL(/view=favourites/);
});

test('private favourites include records and CDs and survive reloads', async ({ page, browser }) => {
  const favouritesState = { version: 0, items: [] };
  const payload = {
    CSV: 'Artist,Title,release_id,Format\nFavourite Artist,Record,991501,LP\nFavourite Artist,Disc,991502,CD\n',
    META: {}, EXTRA: {}, COVERS: {}, PORTRAITS: {}
  };
  await seedOwner(page);
  await mockCloud(page, { owner: true, payload, favouritesState });
  await page.goto('/hosted.html');
  await expect(page.locator('#out .record-card button')).toHaveCount(1);
  await page.locator('#out .tile').click();
  await page.locator('#dlg [data-detail-favourite]').click();
  await expect.poll(() => favouritesState.items).toEqual(['id:991501']);
  await expect(page.locator('#dlg [data-detail-favourite]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#dlg .x').click();
  await page.locator('#vcd').click();
  await expect(page.locator('#out .record-card button')).toHaveCount(1);
  await page.locator('#out .tile').click();
  await page.locator('#dlg [data-detail-favourite]').click();
  await expect.poll(() => favouritesState.items).toEqual(['id:991501', 'id:991502']);
  await page.locator('#dlg .x').click();
  await page.locator('#vfavourites').click();
  await expect(page.locator('#out .tile')).toHaveCount(1);
  await expect(page.locator('#out')).toContainText('Disc');
  await expect(page.locator('#out .ttl').filter({ hasText: /^Record$/ })).toHaveCount(0);
  await expect(page).toHaveURL(/view=favourites&media=cd/);
  await page.reload();
  await expect(page.locator('#vfavourites')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#out .tile')).toHaveCount(1);
  await expect(page.locator('#out')).toContainText('Disc');
  const other = await browser.newPage();
  try {
    await mockCloud(other, { owner: false, payload, favouritesState });
    await other.goto('/hosted.html');
    await expect(other.locator('#collection-login')).toBeVisible();
    await expect(other.locator('#vfavourites')).toBeHidden();
    await expect(other.locator('#dlg [data-detail-favourite]')).toHaveCount(0);
  } finally { await other.close(); }
  await page.locator('#out .tile').filter({ hasText: 'Disc' }).click();
  await page.locator('#dlg [data-detail-favourite]').click();
  await expect.poll(() => favouritesState.items).toEqual(['id:991501']);
  await page.locator('#dlg .x').click();
  await expect(page.locator('#out')).toContainText('No favourites yet');
  await page.setViewportSize({ width: 320, height: 800 });
  await expect(page.locator('#out')).toContainText('No favourites yet');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  const favouritesButton = page.getByRole('button', { name: 'Favourites', exact: true });
  await expect(favouritesButton).toBeVisible();
  await expect(favouritesButton).toHaveAttribute('aria-pressed', 'true');
  const bounds = await favouritesButton.boundingBox();
  const moreBounds = await page.locator('#mobile-more > summary').boundingBox();
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(moreBounds.x);
  expect(await page.locator('.seg button:visible').evaluateAll(buttons =>
    buttons.every(button => button.scrollWidth <= button.clientWidth)
  )).toBe(true);
  await page.locator('#vgrid').click();
  await expect(favouritesButton).toHaveAttribute('aria-pressed', 'false');
  const searchBounds = await page.locator('.bar .search').boundingBox();
  const filterBounds = await page.locator('#filters-btn').boundingBox();
  const gridBounds = await favouritesButton.boundingBox();
  expect(Math.abs(gridBounds.y - filterBounds.y)).toBeLessThan(1);
  expect(filterBounds.x).toBeGreaterThanOrEqual(searchBounds.x + searchBounds.width);
  expect(gridBounds.x).toBeGreaterThanOrEqual(filterBounds.x + filterBounds.width);
  await favouritesButton.click();
  await expect(page.locator('#out .tile')).toHaveCount(1);
  await expect(favouritesButton).toHaveAttribute('aria-pressed', 'true');
  await page.setViewportSize({ width: 1152, height: 800 });
  await expect(favouritesButton.locator('.favourites-label')).toBeVisible();
  await expect(favouritesButton.locator('.favourites-heart')).toBeHidden();
});

test('a stale favourites save does not replace newer private favourites', async ({ page }) => {
  const favouritesState = { version: 0, items: [] };
  await seedOwner(page);
  await mockCloud(page, { owner: true, favouritesState });
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile')).toHaveCount(1);
  favouritesState.version = 1;
  favouritesState.items = ['id:999999'];
  await page.locator('#out .tile').click();
  await page.locator('#dlg [data-detail-favourite]').click();
  await expect(page.locator('#notice-message')).toContainText('Favourites changed');
  expect(favouritesState.items).toEqual(['id:999999']);
  await page.locator('#dlg .x').click();
  await page.locator('#vfavourites').click();
  await expect(page.locator('#out')).toContainText('Reload');
});

test('favourites are private in backups and restore atomically with the collection', async ({ page, browser }, testInfo) => {
  const favouritesState = { version: 0, items: ['id:999123'] };
  let publicSave;
  await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
  await seedOwner(page);
  await mockCloud(page, { owner: true, favouritesState, allowAssetRehash: true, onSave: value => { publicSave = value; } });
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile')).toHaveCount(1);
  await page.locator('#collection-tools summary').click();
  const [backup] = await Promise.all([page.waitForEvent('download'), page.locator('#save-html-to-btn').click()]);
  const backupPath = testInfo.outputPath('favourites-backup.html');
  await backup.saveAs(backupPath);
  expect(readFileSync(backupPath, 'utf8')).toContain('"privateFavourites":["id:999123"]');
  await page.locator('#out .tile').click();
  await page.locator('#dlg [data-detail-favourite]').click();
  await expect.poll(() => favouritesState.items).toEqual([]);
  await page.locator('#dlg .x').click();
  page.on('dialog', dialog => dialog.accept());
  await Promise.all([page.waitForEvent('load'), page.locator('#import-html-file').setInputFiles(backupPath)]);
  await expect.poll(() => favouritesState.items).toEqual(['id:999123']);
  expect(publicSave.META.privateFavourites).toBeUndefined();
  const context = await browser.newContext();
  try {
    const local = await context.newPage();
    await local.goto(pathToFileURL(backupPath).href);
    await local.locator('#vfavourites').click();
    await expect(local.locator('#out .tile')).toHaveCount(1);
    await local.locator('#out .tile').click();
    await local.locator('#dlg [data-detail-favourite]').click();
    await expect(local.locator('#dlg [data-detail-favourite]')).toHaveAttribute('aria-pressed', 'false');
    await local.locator('#dlg .x').click();
    await local.reload();
    if (await local.locator('#vfavourites').getAttribute('aria-pressed') !== 'true') await local.locator('#vfavourites').click();
    await expect(local.locator('#out')).toContainText('No favourites yet');
    await local.locator('#vgrid').click();
    await local.locator('#out .tile').click();
    await local.locator('#dlg [data-detail-favourite]').click();
    await expect(local.locator('#dlg [data-detail-favourite]')).toHaveAttribute('aria-pressed', 'true');
    await local.locator('#dlg .x').click();
    await local.reload();
    if (await local.locator('#vfavourites').getAttribute('aria-pressed') !== 'true') await local.locator('#vfavourites').click();
    await expect(local.locator('#out .tile')).toHaveCount(1);
    await local.evaluate(() => {
      localStorage.setItem('rcFavourites_v1', '{invalid');
      window.dispatchEvent(new StorageEvent('storage', { key: 'rcFavourites_v1' }));
    });
    await expect(local.locator('#out')).toContainText('Could not load favourites');
    await local.locator('#vgrid').click();
    await local.locator('#out .tile').click();
    await expect(local.locator('#dlg [data-detail-favourite]')).toHaveCount(0);
  } finally { await context.close(); }
});

test('owner backup is blocked when private favourites cannot load', async ({ page }) => {
  await seedOwner(page);
  await mockCloud(page, { owner: true, favouritesLoadFailure: true });
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile')).toHaveCount(1);
  await page.locator('#collection-tools summary').click();
  await page.locator('#save-html-to-btn').click();
  await expect(page.locator('#notice-message')).toContainText('Private favourites are unavailable');
});

test('record plays create private journal dates, sync across devices and undo safely', async ({ page, browser }) => {
  const journalState = { version: 0, items: [] };
  const journalRequests = [];
  let publicSave;
  await seedOwner(page);
  await mockCloud(page, { owner: true, journalState, onJournalRequest: action => journalRequests.push(action), onSave: value => { publicSave = value; } });
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile')).toHaveCount(1);
  expect(journalRequests).toEqual([]);
  await page.locator('#out .tile').click();
  await page.locator('#dlg [data-play="1"]').click();
  await expect(page.locator('#dlg [data-plays]')).toHaveText('1');
  await expect(page.locator('#notice-message')).toContainText('saved to cloud');
  expect(journalState.items).toHaveLength(1);
  expect(journalState.items[0]).toMatchObject({ key: 'id:999123', artist: 'Cloud Test Artist', title: 'Cloud Test Album' });
  expect(Number.isFinite(Date.parse(journalState.items[0].at))).toBe(true);

  const other = await browser.newPage();
  try {
    await seedOwner(other);
    await mockCloud(other, { owner: true, journalState });
    await other.goto('/hosted.html');
    await other.locator('#collection-tools summary').click();
    await other.locator('#journal-btn').click();
    await expect(other.locator('#journal-status')).toContainText('1 dated play');
    await expect(other.locator('#journal-list')).toContainText('Cloud Test Album');
  } finally { await other.close(); }
  await page.locator('#notice-undo').click();
  await expect(page.locator('#dlg [data-plays]')).toHaveText('0');
  await expect.poll(() => journalState.items.length).toBe(0);
  await expect.poll(() => publicSave && publicSave.CSV).toContain('Cloud Test Album');
  expect(publicSave.META.privateJournal).toBeUndefined();
  const guest = await browser.newPage();
  try {
    await mockCloud(guest, { owner: false });
    await guest.goto('/hosted.html');
    await expect(guest.locator('#collection-login')).toBeVisible();
    await expect(guest.locator('#journal-btn')).toBeHidden();
    await expect(guest.locator('#journal-list')).toHaveText('');
  } finally { await guest.close(); }
});

test('mobile artwork opens the private journal and tools remain directly accessible', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  const journalState = { version: 0, items: [] };
  const journalRequests = [];
  await seedOwner(page);
  await mockCloud(page, { owner: true, journalState, onJournalRequest: action => journalRequests.push(action) });
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile')).toHaveCount(1);
  expect(journalRequests).toEqual([]);
  await page.getByRole('button', { name: 'Open listening journal' }).click();
  await expect(page.locator('#journal-status')).toContainText('0 dated plays');
  expect(journalRequests).toHaveLength(1);
  await page.locator('#journal-close').click();
  await page.locator('#shelf-journal').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#journal-dlg')).toBeVisible();
  await page.locator('#journal-close').click();
  const tools = page.getByLabel('Collection tools', { exact: true });
  const more = page.locator('#mobile-more > summary');
  await expect(more).toHaveAttribute('aria-label', 'More');
  await expect(more).toHaveText('⋯');
  for (const width of [320, 390, 600]) {
    await page.setViewportSize({ width, height: 844 });
    const titleBounds = await page.locator('#fact-toggle').boundingBox();
    const shelfBounds = await page.locator('#shelf-journal').boundingBox();
    const taglineBounds = await page.locator('.record-shop-tagline').boundingBox();
    expect(shelfBounds.width).toBeGreaterThan(Math.min(115, width * 0.23) + 10);
    expect(Math.abs(shelfBounds.y + shelfBounds.height / 2 - titleBounds.y - titleBounds.height / 2)).toBeLessThan(1);
    expect(shelfBounds.x).toBeGreaterThanOrEqual(titleBounds.x + titleBounds.width + 8);
    expect(taglineBounds.y).toBeGreaterThanOrEqual(shelfBounds.y + shelfBounds.height);
    await page.locator('#shelf-journal').click();
    await expect(page.locator('#journal-dlg')).toBeVisible();
    await page.locator('#journal-close').click();
    const searchBounds = await page.locator('.bar .search').boundingBox();
    const filterBounds = await page.locator('#filters-btn').boundingBox();
    const favouriteBounds = await page.locator('#vfavourites').boundingBox();
    const toolsBounds = await tools.boundingBox();
    const moreBounds = await more.boundingBox();
    expect(moreBounds.width).toBe(44);
    expect(moreBounds.height).toBe(44);
    expect(Math.abs(filterBounds.x - searchBounds.x - searchBounds.width - 8)).toBeLessThan(1);
    expect(Math.abs(favouriteBounds.x - filterBounds.x - filterBounds.width - 8)).toBeLessThan(1);
    expect(Math.abs(toolsBounds.x - favouriteBounds.x - favouriteBounds.width - 8)).toBeLessThan(1);
    expect(Math.abs(toolsBounds.x + toolsBounds.width - moreBounds.x - moreBounds.width)).toBeLessThan(1);
    await tools.click();
    await expect(page.locator('#health-btn')).toBeVisible();
    await expect(page.locator('#journal-btn')).toBeHidden();
    const bounds = await page.locator('#collection-tools .tools-panel').boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    await page.keyboard.press('Escape');
    await expect(page.locator('#collection-tools')).not.toHaveAttribute('open', '');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.locator('#filters-btn').focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('#vfavourites')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(tools).toBeFocused();
  await page.locator('#vartists').click();
  for (const width of [320, 390, 600]) {
    await page.setViewportSize({ width, height: 844 });
    const toolsBounds = await tools.boundingBox();
    const moreBounds = await page.locator('#mobile-more > summary').boundingBox();
    expect(Math.abs(toolsBounds.x + toolsBounds.width - moreBounds.x - moreBounds.width)).toBeLessThan(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await tools.click();
  await page.locator('#health-btn').click();
  await expect(page.locator('#health-dlg')).toBeVisible();
  await page.locator('#health-close').click();
  await page.setViewportSize({ width: 1152, height: 844 });
  await expect(tools).toHaveText('Collection tools');
  await tools.click();
  await expect(page.locator('#journal-btn')).toBeVisible();
});

test('journal uses compact searchable pages without losing older plays', async ({ page }) => {
  const journalState = {
    version: 0,
    items: Array.from({ length: 45 }, (_, index) => ({
      id: index.toString(16).padStart(32, '0'), key: 'id:999123',
      artist: index === 44 ? 'Á very long artist name with several collaborators and a long credit' : 'Journal Artist',
      title: 'Album ' + String(index).padStart(2, '0'),
      at: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString()
    }))
  };
  await mockCloud(page, { journalState });
  await page.goto('/hosted.html');
  await page.locator('#out .tile').click();
  const plays = await page.locator('#dlg [data-plays]').textContent();
  await page.keyboard.press('Escape');
  await page.locator('#shelf-journal').click();
  const rows = page.locator('#journal-list .journal-row');
  await expect(rows).toHaveCount(20);
  await expect(rows.first().locator('.journal-title')).toHaveText('Album 44');
  await expect(page.locator('#journal-page-status')).toContainText('Page 1 of 3');
  await expect(page.locator('#journal-prev')).toBeDisabled();
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect((await rows.first().boundingBox()).height).toBeLessThanOrEqual(70);
    expect(await page.locator('#journal-dlg').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    expect(await page.locator('#journal-list').evaluate(node => node.clientHeight <= 400)).toBe(true);
  }
  await page.locator('#journal-next').click();
  await expect(rows.first().locator('.journal-title')).toHaveText('Album 24');
  await expect(page.locator('#journal-page-status')).toContainText('21-40 of 45');
  await page.locator('#journal-next').click();
  await expect(rows).toHaveCount(5);
  await expect(rows.first().locator('.journal-title')).toHaveText('Album 04');
  await expect(page.locator('#journal-next')).toBeDisabled();
  await page.locator('#journal-prev').click();
  await expect(rows).toHaveCount(20);
  await page.getByRole('searchbox', { name: 'Search listening journal' }).fill('a very long');
  await expect(rows).toHaveCount(1);
  await expect(rows.first().locator('.journal-title')).toHaveText('Album 44');
  await expect(page.locator('#journal-status')).toContainText('1 match.');
  await expect(page.locator('#journal-pagination')).toBeHidden();
  await page.locator('#journal-search').fill('ALBUM 00');
  await expect(rows).toHaveCount(1);
  page.once('dialog', dialog => dialog.accept());
  await rows.first().getByRole('button', { name: /^Remove journal date:/ }).click();
  await expect(page.locator('#journal-list')).toHaveText('No plays match your search.');
  expect(journalState.items).toHaveLength(44);
  await page.locator('#journal-search').fill('');
  await expect(rows).toHaveCount(20);
  await expect(page.locator('#journal-page-status')).toContainText('Page 1 of 3');
  await page.locator('#journal-close').click();
  await page.locator('#out .tile').click();
  await expect(page.locator('#dlg [data-plays]')).toHaveText(plays);
});

test('removing the only entry on the last journal page returns to the previous page', async ({ page }) => {
  const journalState = {
    version: 0,
    items: Array.from({ length: 21 }, (_, index) => ({
      id: index.toString(16).padStart(32, '0'), key: 'id:999123',
      artist: 'Journal Artist', title: 'Album ' + index,
      at: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString()
    }))
  };
  await mockCloud(page, { journalState });
  await page.goto('/hosted.html');
  await page.locator('#shelf-journal').click();
  await expect(page.locator('#journal-next')).toBeEnabled();
  await page.locator('#journal-next').click();
  await expect(page.locator('#journal-list .journal-row')).toHaveCount(1);
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#journal-list').getByRole('button', { name: /^Remove journal date:/ }).click();
  await expect(page.locator('#journal-list .journal-row')).toHaveCount(20);
  await expect(page.locator('#journal-pagination')).toBeHidden();
  expect(journalState.items).toHaveLength(20);
});

test('journal removal reports a failed page refresh without claiming the saved deletion failed', async ({ page }) => {
  const journalState = { version: 0, items: [{
    id: 'a'.repeat(32), key: 'id:999123', artist: 'Mock', title: 'Album',
    at: '2026-01-01T00:00:00.000Z'
  }] };
  await mockCloud(page, { journalState });
  await page.goto('/hosted.html');
  await page.locator('#shelf-journal').click();
  await expect(page.locator('#journal-list .journal-row')).toHaveCount(1);
  await page.route(CLOUD_ORIGIN + '/rest/v1/rpc/journal_page', route => route.fulfill({
    status: 503, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'Journal page unavailable' })
  }));
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#journal-list').getByRole('button', { name: /^Remove journal date:/ }).click();
  await expect(page.locator('#notice-message')).toContainText('Journal date removed');
  await expect(page.locator('#journal-status')).toContainText('Could not load the listening journal');
  expect(journalState.items).toHaveLength(0);
});

test('clears every journal page after confirmation without changing play counts', async ({ page }) => {
  const journalState = {
    version: 3,
    items: Array.from({ length: 45 }, (_, index) => ({
      id: index.toString(16).padStart(32, '0'), key: 'id:999123', artist: 'Journal Artist',
      title: 'Album ' + index, at: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString()
    }))
  };
  const requests = [];
  await mockCloud(page, { journalState, onJournalRequest: action => requests.push(action) });
  await page.goto('/hosted.html');
  await page.locator('#out .tile').click();
  const plays = await page.locator('#dlg [data-plays]').textContent();
  await page.keyboard.press('Escape');
  await page.locator('#shelf-journal').click();
  await expect(page.locator('#journal-status')).toContainText('45 dated plays');
  await page.locator('#journal-search').fill('Album 44');
  await expect(page.locator('#journal-status')).toContainText('1 match');
  page.once('dialog', dialog => dialog.dismiss());
  await page.locator('#journal-clear').click();
  expect(journalState.items).toHaveLength(45);
  expect(requests).not.toContain('clear');
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#journal-clear').click();
  await expect(page.locator('#notice-message')).toContainText('Journal cleared');
  await expect(page.locator('#journal-status')).toContainText('0 dated plays');
  await expect(page.locator('#journal-clear')).toBeDisabled();
  expect(journalState.items).toHaveLength(0);
  expect(journalState.version).toBe(4);
  await page.locator('#journal-close').click();
  await page.locator('#out .tile').click();
  await expect(page.locator('#dlg [data-plays]')).toHaveText(plays);
});

test('clearing a stale journal does not erase another device’s newer entries', async ({ page }) => {
  const item = { id: 'a'.repeat(32), key: 'id:999123', artist: 'Mock', title: 'Album', at: '2026-01-01T00:00:00.000Z' };
  const journalState = { version: 0, items: [item] };
  await mockCloud(page, { journalState });
  await page.goto('/hosted.html');
  await page.locator('#shelf-journal').click();
  await expect(page.locator('#journal-clear')).toBeEnabled();
  journalState.items.push({ ...item, id: 'b'.repeat(32), title: 'Newer play' });
  journalState.version++;
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#journal-clear').click();
  await expect(page.locator('#notice-message')).toContainText('Nothing was cleared');
  await expect(page.locator('#journal-status')).toContainText('2 dated plays');
  expect(journalState.items).toHaveLength(2);
});

for (const committed of [true, false]) {
  test(`clear journal verifies a lost response ${committed ? 'after' : 'without'} a commit`, async ({ page }) => {
    const journalState = { version: 0, items: [{
      id: 'a'.repeat(32), key: 'id:999123', artist: 'Mock', title: 'Album', at: '2026-01-01T00:00:00.000Z'
    }] };
    let attempts = 0;
    await mockCloud(page, { journalState });
    await page.route(CLOUD_ORIGIN + '/rest/v1/rpc/clear_collection_journal', async route => {
      attempts++;
      if (committed) { journalState.items = []; journalState.version++; }
      await route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
        body: JSON.stringify({ message: 'Response lost' }) });
    });
    await page.goto('/hosted.html');
    await page.locator('#shelf-journal').click();
    await expect(page.locator('#journal-clear')).toBeEnabled();
    page.once('dialog', dialog => dialog.accept());
    await page.locator('#journal-clear').click();
    await expect(page.locator('#notice-message')).toContainText(committed ? 'Journal cleared' : 'Could not confirm whether');
    await expect(page.locator('#journal-status')).toContainText(committed ? '0 dated plays' : '1 dated play');
    expect(attempts).toBe(1);
  });
}

test('clearing an offline journal persists after reloading the HTML backup', async ({ page }) => {
  const localFile = pathToFileURL(join(__dirname, '..', '..', 'index.html')).href;
  await page.goto(localFile);
  await page.evaluate(() => localStorage.setItem('rcListeningJournal_v1', JSON.stringify([{
    id: 'a'.repeat(32), key: 'id:1', artist: 'Offline', title: 'Album', at: '2026-01-01T00:00:00.000Z'
  }])));
  await page.reload();
  await page.locator('#shelf-journal').click();
  await expect(page.locator('#journal-clear')).toBeEnabled();
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#journal-clear').click();
  await expect(page.locator('#journal-status')).toContainText('0 dated plays');
  await page.reload();
  await page.locator('#shelf-journal').click();
  await expect(page.locator('#journal-status')).toContainText('0 dated plays');
  await expect(page.locator('#journal-clear')).toBeDisabled();
});

test('play confirmations expire, clear on leaving the record and still support Undo', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-14T09:00:00Z') });
  await page.clock.pauseAt(new Date('2026-12-14T09:00:00Z'));
  await page.goto(pathToFileURL(join(__dirname, '..', '..', 'index.html')).href);
  const record = page.locator('#out .tile').first();
  await record.click();
  const count = Number(await page.locator('#dlg [data-plays]').textContent());
  await page.locator('#dlg [data-play="1"]').click();
  await expect(page.locator('#dlg [data-plays]')).toHaveText(String(count + 1));
  await expect(page.locator('#notice-undo')).toBeVisible();
  await page.clock.fastForward(7999);
  await expect(page.locator('#notice')).toBeVisible();
  await page.clock.fastForward(1);
  await expect(page.locator('#notice')).toBeHidden();
  await page.locator('#dlg [data-play="1"]').click();
  await expect(page.locator('#dlg [data-plays]')).toHaveText(String(count + 2));
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#notice')).toBeHidden();
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#dlg [data-plays]')).toHaveText(String(count + 2));
  await page.locator('#dlg [data-play="1"]').click();
  await expect(page.locator('#dlg [data-plays]')).toHaveText(String(count + 3));
  await page.keyboard.press('Escape');
  await expect(page.locator('#notice')).toBeHidden();
  await record.click();
  await page.locator('#dlg [data-play="1"]').click();
  await expect(page.locator('#dlg [data-plays]')).toHaveText(String(count + 4));
  await page.locator('#notice-undo').click();
  await expect(page.locator('#dlg [data-plays]')).toHaveText(String(count + 3));
});

test('logging reloads journal changes from another device and preserves dates', async ({ page }) => {
  const journalState = { version: 0, items: [] };
  await seedOwner(page);
  await mockCloud(page, { owner: true, journalState });
  await page.goto('/hosted.html');
  await page.locator('#out .tile').click();
  await expect(page.locator('#dlg .record-actions [data-play="1"] + [data-play="-1"]')).toHaveCount(1);
  await expect(page.locator('#dlg .d-nav [data-play="-1"]')).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await page.locator('#dlg .record-actions').evaluate(el => {
    const buttons = [...el.querySelectorAll('button')];
    return new Set(buttons.map(button => button.getBoundingClientRect().top)).size === 1 &&
      el.scrollWidth <= el.clientWidth && buttons.every(button => button.scrollWidth <= button.clientWidth);
  })).toBe(true);
  await page.locator('#dlg [data-play="1"]').click();
  await expect(page.locator('#dlg [data-plays]')).toHaveText('1');
  await expect(page.locator('#notice-message')).toContainText('saved to cloud');
  journalState.version++;
  await page.locator('#dlg [data-play="1"]').click();
  await expect(page.locator('#dlg [data-plays]')).toHaveText('2');
  await expect(page.locator('#notice-message')).toContainText('saved to cloud');
  expect(journalState.items).toHaveLength(2);
  await page.locator('#dlg .x').click();
  await page.locator('#collection-tools summary').click();
  await page.locator('#journal-btn').click();
  await expect(page.locator('#journal-status')).toContainText('2 dated plays');
  await page.locator('#journal-close').click();
  await page.locator('#out .tile').click();
  await page.locator('#dlg [data-play="1"]').click();
  await expect(page.locator('#dlg [data-plays]')).toHaveText('3');
  await expect(page.locator('#notice-message')).toContainText('saved to cloud');
  expect(journalState.items).toHaveLength(3);
  await page.locator('#dlg [data-play="-1"]').click();
  await expect(page.locator('#dlg [data-plays]')).toHaveText('2');
  expect(journalState.items).toHaveLength(3);
});

test('unavailable journal storage blocks logging without changing the play count', async ({ page }) => {
  await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
  await seedOwner(page);
  await mockCloud(page, { owner: true, journalLoadFailure: true });
  await page.goto('/hosted.html');
  await page.locator('#out .tile').click();
  await page.locator('#dlg [data-play="1"]').click();
  await expect(page.locator('#notice-message')).toContainText('Could not log the play');
  await expect(page.locator('#dlg [data-plays]')).toHaveText('0');
  await page.locator('#dlg .x').click();
  await page.locator('#collection-tools summary').click();
  await page.locator('#save-html-to-btn').click();
  await expect(page.locator('#notice-message')).toContainText('Could not save the HTML backup');
  await expect(page.locator('#notice-message')).toContainText('Journal storage unavailable');
});

test('a confirmed journal save survives a lost response without logging twice', async ({ page }) => {
  const journalState = { version: 0, items: [] };
  await seedOwner(page);
  await mockCloud(page, { owner: true, journalState, journalSaveFailure: 'afterCommit' });
  await page.goto('/hosted.html');
  await page.locator('#out .tile').click();
  await page.locator('#dlg [data-play="1"]').click();
  await expect(page.locator('#dlg [data-plays]')).toHaveText('1');
  await expect(page.locator('#notice-message')).toContainText('saved to cloud');
  expect(journalState.items).toHaveLength(1);
});

test('private journal is included in owner HTML backups and restored atomically', async ({ page, browser }, testInfo) => {
  const item = { id: 'a'.repeat(32), key: 'id:999123', artist: 'Cloud Test Artist', title: 'Cloud Test Album', at: '2026-01-02T03:04:05.000Z' };
  const journalState = { version: 0, items: [item] };
  let publicSave;
  await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
  await seedOwner(page);
  await mockCloud(page, { owner: true, journalState, allowAssetRehash: true, onSave: value => { publicSave = value; } });
  await page.goto('/hosted.html');
  await page.locator('#collection-tools summary').click();
  const [backup] = await Promise.all([page.waitForEvent('download'), page.locator('#save-html-to-btn').click()]);
  const backupPath = testInfo.outputPath('journal-backup.html');
  await backup.saveAs(backupPath);
  expect(readFileSync(backupPath, 'utf8')).toContain('"privateJournal":');
  if (!await page.locator('#collection-tools').evaluate(node => node.open)) await page.locator('#collection-tools summary').click();
  await page.locator('#journal-btn').click();
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#journal-list').getByRole('button', { name: /^Remove journal date:/ }).click();
  await expect(page.locator('#journal-status')).toContainText('0 dated plays');
  await page.locator('#journal-close').click();
  page.on('dialog', dialog => dialog.accept());
  await Promise.all([page.waitForEvent('load'), page.locator('#import-html-file').setInputFiles(backupPath)]);
  expect(journalState.items).toEqual([item]);
  expect(publicSave.META.privateJournal).toBeUndefined();

  const offline = await browser.newPage();
  try {
    await offline.goto(pathToFileURL(backupPath).href);
    await offline.locator('#collection-tools summary').click();
    await offline.locator('#journal-btn').click();
    await expect(offline.locator('#journal-status')).toContainText('1 dated play');
    await expect(offline.locator('#journal-list')).toContainText('Cloud Test Album');
    await offline.locator('#journal-close').click();
    await offline.locator('#out .tile').click();
    await offline.locator('#dlg [data-queue-add]').click();
    await offline.locator('#dlg .x').click();
    await openBrowseControls(offline);
    await offline.locator('#queue-btn').click();
    await offline.locator('#queue-list [data-queue-action="complete"]').click();
    await expect.poll(() => offline.evaluate(() => JSON.parse(localStorage.getItem('rcListeningJournal_v1')).length)).toBe(2);
    await offline.locator('#notice-undo').click();
    await expect.poll(() => offline.evaluate(() => JSON.parse(localStorage.getItem('rcListeningJournal_v1')).length)).toBe(1);
    await expect(offline.locator('#queue-list .queue-item')).toHaveCount(1);
    await offline.evaluate(() => {
      window.originalJournalTestSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) {
        if (key === 'rcQueue_v1') throw new Error('Storage full');
        return window.originalJournalTestSetItem.call(this, key, value);
      };
    });
    await offline.locator('#queue-list [data-queue-action="complete"]').click();
    await expect(offline.locator('#notice-message')).toContainText('play was not logged');
    await expect.poll(() => offline.evaluate(() => JSON.parse(localStorage.getItem('rcListeningJournal_v1')).length)).toBe(1);
    await offline.evaluate(() => { Storage.prototype.setItem = window.originalJournalTestSetItem; });
    await offline.locator('#queue-close').click();
    await offline.locator('#out .tile').click();
    await offline.evaluate(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) {
        if (key === 'rcListeningJournal_v1') throw new Error('Storage full');
        return original.call(this, key, value);
      };
    });
    await offline.locator('#dlg [data-play="1"]').click();
    await expect(offline.locator('#notice-message')).toContainText('Could not save the journal');
    await expect(offline.locator('#dlg [data-plays]')).toHaveText('0');
  } finally { await offline.close(); }
});

test('collection health reports missing data on demand for records and CDs', async ({ page }) => {
  const payload = {
    CSV: 'Artist,Title,release_id,Format\nHealth Artist,Record,991501,LP\nHealth Artist,Disc,991502,CD\n',
    META: {}, EXTRA: {}, COVERS: {}, PORTRAITS: {}
  };
  await mockCloud(page, { payload });
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile')).toHaveCount(1);
  await page.locator('#collection-tools summary').click();
  await page.locator('#health-btn').click();
  const report = page.locator('#health-dlg');
  await expect(report).toContainText('Missing covers');
  await expect(report).toContainText('2 releases of 2');
  await report.locator('summary').filter({ hasText: 'Missing covers' }).click();
  await expect(report.getByRole('button', { name: 'Health Artist — Disc' }).first()).toBeVisible();
  await report.getByRole('button', { name: 'Health Artist — Disc' }).first().click();
  await expect(page.locator('#dlg')).toContainText('Disc');
});

test('musician connections show shared saved credits across records and CDs', async ({ page }) => {
  const payload = {
    CSV: 'Artist,Title,release_id,Format\nFirst Artist,First Album,991501,LP\nSecond Artist,Second Album,991502,CD\nOther Artist,Other Album,991503,LP\n',
    META: {}, EXTRA: { credits: {
      991501: { pers: [{ n: 'Shared Musician', r: 'piano' }], trk: [] },
      991502: { pers: [{ n: 'Shared Musician', r: 'bass' }], trk: [] },
      991503: { pers: [{ n: 'Different Musician', r: 'drums' }], trk: [] }
    } }, COVERS: {}, PORTRAITS: {}
  };
  await mockCloud(page, { payload });
  await page.goto('/hosted.html');
  await page.locator('#out .tile').filter({ hasText: 'First Album' }).click();
  const connections = page.locator('#dlg .musician-connections');
  await connections.locator('summary').click();
  await expect(connections).toContainText('Shared Musician');
  await expect(connections).not.toContainText('Other Album');
  await connections.getByRole('button', { name: 'Second Artist — Second Album' }).click();
  await expect(page.locator('#dlg')).toContainText('Second Album');
});

test('insights use collection counts without including CDs', async ({ page }) => {
  const payload = {
    CSV: 'Artist,Title,release_id,Format,Label,Released,CollectionFolder,Music Classification,Collection # of Auditions\n' +
      'Session Artist,Unplayed,991101,LP,Example Label,1965,Jazz,S-Tier,0\n' +
      'Session Artist,Favourite,991102,LP,Example Label,1972,Jazz,A-Tier,2\n' +
      'Other Artist,CD only,991103,CD,Other Label,1981,Rock,S-Tier,0\n',
    META: {}, EXTRA: {}, COVERS: {}, PORTRAITS: {}
  };
  await mockCloud(page, { payload });
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile')).toHaveCount(2);
  await page.locator('#collection-tools > summary').click();
  await page.locator('#journal-btn').click();
  await page.locator('#insights-btn').click();
  await expect(page.locator('#insights-grid')).toContainText('2 records');
  await expect(page.locator('#insights-grid')).toContainText('1 CD entry');
  await expect(page.locator('#insights-grid')).toContainText('1960s: 1');
  await expect(page.locator('#insights-grid')).toContainText('Example Label: 2');
  await expect(page.locator('#insights-grid')).toContainText('Music classifications');
  await expect(page.locator('#insights-grid')).toContainText('S: 1');
  await page.locator('#insights-close').click();
  await page.setViewportSize({ width: 320, height: 800 });
  await page.locator('#collection-tools > summary').click();
  await page.locator('#journal-btn').click();
  await page.locator('#insights-btn').click();
  await expect(page.locator('#insights-grid')).toContainText('2 records');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test.describe('listening insights', () => {
  test.use({ timezoneId: 'America/New_York' });

  test('summarizes the local month and recent journal pages without loading the full history', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-03-15T12:00:00.000Z'));
    await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
    const items = Array.from({ length: 25 }, (_, i) => ({
      id: (i + 1).toString(16).padStart(32, '0'), key: 'id:1', artist: 'Earlier',
      title: 'Old album', at: '2026-03-01T04:59:59.999Z'
    }));
    items.push(
      { id: 'a'.repeat(32), key: 'id:1', artist: 'First', title: 'March start', at: '2026-03-01T05:00:00.000Z' },
      { id: 'b'.repeat(32), key: 'id:2', artist: 'Second', title: 'Recent album', at: '2026-03-10T12:00:00.000Z' }
    );
    const requests = [];
    await mockCloud(page, { journalState: { version: 1, items } });
    await page.route(CLOUD_ORIGIN + '/rest/v1/rpc/journal_page', route => {
      requests.push(route.request().postDataJSON());
      return route.fallback();
    });
    await page.goto('/hosted.html');
    expect(requests).toHaveLength(0);
    await page.locator('#collection-tools summary').click();
    await page.locator('#journal-btn').click();
    await page.locator('#insights-btn').click();
    const listening = page.locator('#listening-insights');
    await expect(listening.locator('#listening-insights-status')).toContainText('2 dated plays in March 2026');
    await expect(listening).toContainText('Older play counts may not have dates');
    await expect(listening).toContainText('Recent dated plays (all time)');
    await expect(listening.locator('li')).toHaveCount(3);
    await expect(listening.locator('li').first()).toContainText('Second — Recent album');
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      page_number: 0, page_size: 3, search_text: '',
      month_start: '2026-03-01T05:00:00.000Z', month_end: '2026-04-01T04:00:00.000Z'
    });
    await page.setViewportSize({ width: 320, height: 800 });
    expect(await page.locator('#insights-dlg').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.locator('#insights-close').click();
    await page.locator('#collection-tools summary').click();
    const [backup] = await Promise.all([page.waitForEvent('download'), page.locator('#save-html-to-btn').click()]);
    expect(readFileSync(await backup.path(), 'utf8')).toContain('id="insights-grid"></div>');
  });

  test('reports an unavailable journal and retries when insights reopen', async ({ page }) => {
    let attempts = 0;
    await mockCloud(page);
    await page.route(CLOUD_ORIGIN + '/rest/v1/rpc/journal_page', route => {
      if (++attempts > 1) return route.fallback();
      return route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
        body: JSON.stringify({ message: 'Journal unavailable' }) });
    });
    await page.goto('/hosted.html');
    await page.locator('#collection-tools summary').click();
    await page.locator('#journal-btn').click();
    await page.locator('#insights-btn').click();
    await expect(page.locator('#listening-insights-status')).toContainText('Could not load the listening summary: Journal unavailable');
    await expect(page.locator('#insights-grid')).toContainText('Collection');
    await page.locator('#insights-close').click();
    await page.locator('#collection-tools summary').click();
    await page.locator('#journal-btn').click();
    await page.locator('#insights-btn').click();
    await expect(page.locator('#listening-insights-status')).toContainText('0 dated plays');
    await expect(page.locator('#listening-insights')).toContainText('No dated plays yet');
  });

  test('ignores a delayed response after insights are reopened', async ({ page }) => {
    let release, started, finished, attempts = 0;
    const gate = new Promise(resolve => { release = resolve; });
    const firstStarted = new Promise(resolve => { started = resolve; });
    const firstFinished = new Promise(resolve => { finished = resolve; });
    await mockCloud(page);
    await page.route(CLOUD_ORIGIN + '/rest/v1/rpc/journal_page', async route => {
      if (++attempts > 1) return route.fallback();
      started();
      await gate;
      await route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
        body: JSON.stringify({ version: 1, total: 1, match_count: 1, month_count: 1,
          items: [{ id: 'a'.repeat(32), key: 'id:1', artist: 'Old', title: 'Stale', at: '2026-03-01T05:00:00.000Z' }] }) });
      finished();
    });
    await page.goto('/hosted.html');
    await page.locator('#collection-tools summary').click();
    await page.locator('#journal-btn').click();
    await page.locator('#insights-btn').click();
    await firstStarted;
    await page.locator('#insights-close').click();
    await page.locator('#collection-tools summary').click();
    await page.locator('#journal-btn').click();
    await page.locator('#insights-btn').click();
    await expect(page.locator('#listening-insights-status')).toContainText('0 dated plays');
    release();
    await firstFinished;
    await expect(page.locator('#listening-insights')).not.toContainText('Stale');
    await expect(page.locator('#listening-insights-status')).toContainText('0 dated plays');
  });

  test('summarizes and validates a standalone offline journal', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-03-15T12:00:00.000Z'));
    await page.goto(pathToFileURL(join(__dirname, '..', '..', 'index.html')).href);
    await page.evaluate(() => localStorage.setItem('rcListeningJournal_v1', JSON.stringify([
      { id: 'a'.repeat(32), key: 'id:1', artist: 'Offline', title: 'Past', at: '2026-03-01T04:59:59.999Z' },
      { id: 'b'.repeat(32), key: 'id:2', artist: 'Offline', title: 'New', at: '2026-03-01T05:00:00.000Z' }
    ])));
    await page.locator('#collection-tools summary').click();
    await page.locator('#journal-btn').click();
    await page.locator('#insights-btn').click();
    await expect(page.locator('#listening-insights-status')).toContainText('1 dated play in March 2026');
    await expect(page.locator('#listening-insights li').first()).toContainText('Offline — New');
    await page.locator('#insights-close').click();
    await page.evaluate(() => localStorage.setItem('rcListeningJournal_v1', '{invalid'));
    await page.locator('#collection-tools summary').click();
    await page.locator('#journal-btn').click();
    await page.locator('#insights-btn').click();
    await expect(page.locator('#listening-insights-status')).toContainText('Could not load the listening summary');
  });
});

test('AI enrichment previews missing summaries, stops on errors and persists successes', async ({ page }) => {
  let saved, requests = 0;
  const payload = {
    CSV: 'Artist,Title,release_id,Format\nBatch Artist,Already saved,991201,LP\nBatch Artist,First missing,991202,LP\nBatch Artist,Second missing,991203,LP\n',
    META: {}, EXTRA: { summaries: { '991201': { text: 'Keep this summary', src: 'ai' } } }, COVERS: {}, PORTRAITS: {}
  };
  await seedOwner(page);
  await mockCloud(page, { owner: true, payload, onSave: value => { saved = value; } });
  await page.route('**/.netlify/functions/discogs?status=1', route =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ai: true, discogsToken: true }) }));
  await page.route('**/.netlify/functions/summary', async route => {
    requests++;
    await route.fulfill(requests === 1
      ? { contentType: 'application/json', body: JSON.stringify({ text: 'Generated summary', styles: [] }) }
      : { status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Test failure' }) });
  });
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile')).toHaveCount(3);
  await page.locator('#collection-tools > summary').click();
  await page.locator('#enrichment-btn').click();
  await expect(page.locator('#enrichment-preview li')).toHaveCount(2);
  await expect(page.locator('#enrichment-preview')).not.toContainText('Already saved');
  expect(requests).toBe(0);
  await page.locator('#enrichment-start').click();
  await expect(page.locator('#enrichment-status')).toContainText('Stopped after an error', { timeout: 15000 });
  await expect(page.locator('#enrichment-log')).toContainText('Test failure');
  expect(requests).toBe(2);
  await expect.poll(() => saved && saved.EXTRA.summaries['991202']?.text).toBe('Generated summary');
  expect(saved.EXTRA.summaries['991201'].text).toBe('Keep this summary');
  expect(saved.EXTRA.summaries['991203']).toBeUndefined();
  await page.reload();
  await page.locator('#collection-tools > summary').click();
  await page.locator('#enrichment-btn').click();
  await expect(page.locator('#enrichment-preview li')).toHaveCount(1);
  await expect(page.locator('#enrichment-preview')).toContainText('Second missing');
});

test('AI enrichment stops after the in-flight request', async ({ page }) => {
  let release, requests = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const payload = {
    CSV: 'Artist,Title,release_id,Format\nStop Artist,First,991301,LP\nStop Artist,Second,991302,LP\n',
    META: {}, EXTRA: {}, COVERS: {}, PORTRAITS: {}
  };
  await seedOwner(page);
  await mockCloud(page, { owner: true, payload });
  await page.route('**/.netlify/functions/discogs?status=1', route =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ai: true, discogsToken: true }) }));
  await page.route('**/.netlify/functions/summary', async route => {
    requests++;
    await gate;
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ text: 'Saved first', styles: [] }) });
  });
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile')).toHaveCount(2);
  await page.locator('#collection-tools > summary').click();
  await page.locator('#enrichment-btn').click();
  await page.locator('#enrichment-start').click();
  await expect.poll(() => requests).toBe(1);
  await page.locator('#enrichment-stop').click();
  release();
  await expect(page.locator('#enrichment-status')).toContainText('Stopped. 1 summary generated');
  expect(requests).toBe(1);
});

test('visitors cannot start an AI enrichment batch', async ({ page }) => {
  let requests = 0;
  const payload = {
    CSV: 'Artist,Title,release_id,Format\nVisitor Artist,Album,991401,LP\n',
    META: {}, EXTRA: {}, COVERS: {}, PORTRAITS: {}
  };
  await mockCloud(page, { owner: false, payload });
  await page.route('**/.netlify/functions/discogs?status=1', route =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ai: true, discogsToken: true }) }));
  await page.route('**/.netlify/functions/summary', route => { requests++; return route.abort(); });
  await page.goto('/hosted.html');
  await expect(page.locator('#collection-login')).toBeVisible();
  await expect(page.locator('#out .tile')).toHaveCount(0);
  await expect(page.locator('#enrichment-btn')).toBeHidden();
  expect(requests).toBe(0);
});

test('private wishlist links exact artist or clue matches to collection records', async ({ page }) => {
  const wishlistState = { version: 1, items: [{
    artist: 'Cloud Test Artist', title: 'Wishlist album', reason: 'Interesting album',
    keys: ['Cloud Test Album'], savedAt: '2026-01-01T00:00:00.000Z'
  }] };
  await seedOwner(page);
  await mockCloud(page, { owner: true, wishlistState });
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile')).toHaveCount(1);
  await page.locator('#vwishlist').click();
  const related = page.locator('#wishlist-view-list button').filter({ hasText: 'Cloud Test Artist — Cloud Test Album' });
  await expect(related).toHaveCount(1);
  await related.click();
  await expect(page.locator('#dlg')).toBeVisible();
  await expect(page.locator('#dlg')).toContainText('Cloud Test Album');
});

test('purchase prices are private, editable and included in owner backups', async ({ page }) => {
  let savedPrices, savedCollection;
  await seedOwner(page);
  await mockCloud(page, {
    owner: true,
    prices: { '999123': '12.34' },
    onPriceSave: prices => { savedPrices = prices; },
    onSave: payload => { savedCollection = payload; }
  });
  await page.goto('/hosted.html');
  await page.locator('#out .tile').click();
  await expect(page.locator('#purchase-price')).toBeHidden();
  await page.locator('#dlg summary').filter({ hasText: 'Release details' }).click();
  await expect(page.locator('#purchase-price')).toBeVisible();
  const labels = await page.locator('#dlg .facts dt').allTextContents();
  expect(labels.indexOf('Price (€)')).toBe(labels.indexOf('Plays') + 1);
  await expect(page.locator('#purchase-price')).toHaveValue('12.34');
  await page.locator('#purchase-price').fill('0');
  await page.getByRole('button', { name: 'Save price' }).click();
  await expect.poll(() => savedPrices && savedPrices['999123']).toBe('0.00');
  await page.locator('#dlg textarea[data-edit="recordNotes"]').fill('Updated note');
  await expect.poll(() => savedCollection && savedCollection.CSV).toContain('Updated note');
  expect(savedCollection.CSV).not.toContain('Collection Buy Value');
  expect(savedCollection.CSV).not.toContain('0.00');
  await page.keyboard.press('Escape');
  await page.locator('#collection-tools summary').click();
  await page.locator('#export-btn').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#export-all').click()]);
  const backup = readFileSync(await download.path(), 'utf8');
  expect(backup).toContain('Collection Buy Value');
  expect(backup).toContain('0.00');
});

test('record classifications start fresh and survive cloud saves and CSV backups', async ({ page }) => {
  const payload = {
    CSV: 'Artist,Title,release_id,Format,Rating,Collection Record Condition,Collection Personal Score\n' +
      'Classification artist,Classification album,999123,LP,4,Very Good Plus,S-Tier (Superb)\n',
    META: {}, EXTRA: {}, COVERS: {}, PORTRAITS: {}
  };
  let saved;
  await mockCloud(page, { payload, onSave: value => { saved = value; } });
  await page.goto('/hosted.html');
  await page.locator('#out .tile').click();
  const music = page.getByLabel('Music classification', { exact: true });
  const sound = page.getByLabel('Sound classification', { exact: true });
  const issues = page.getByLabel('Record issues', { exact: true });
  await expect(page.locator('.record-classification > h3')).toHaveText('Classification');
  expect(await page.locator('.record-score').evaluateAll(labels =>
    labels.map(label => label.firstChild.textContent.trim())
  )).toEqual(['Music', 'Sound', 'Record']);
  await expect(page.locator('.record-score select option:first-child')).toHaveText('Not assessed');
  await expect(music).toHaveValue('');
  await expect(sound).toHaveValue('');
  await expect(issues).toHaveValue('');
  await page.locator('#dlg summary').filter({ hasText: 'Release details' }).click();
  await expect(page.locator('#dlg .facts')).toContainText('Very Good Plus');
  await expect(page.locator('#dlg .facts')).toContainText('4 of 5');
  await expect.poll(() => saved && saved.CSV).toContain('Very Good Plus');
  expect(saved.CSV).not.toContain('S-Tier (Superb)');

  await music.selectOption('A-Tier (Amazing)');
  await sound.selectOption('C-Tier (Average)');
  await issues.selectOption('Occasional distracting noise');
  await expect.poll(() => saved && saved.CSV).toContain('Occasional distracting noise');
  expect(saved.CSV).toContain('A-Tier (Amazing)');
  expect(saved.CSV).toContain('C-Tier (Average)');
  expect(saved.CSV).not.toContain('S-Tier (Superb)');
  await page.reload();
  await page.locator('#out .tile').click();
  await expect(music).toHaveValue('A-Tier (Amazing)');
  await expect(sound).toHaveValue('C-Tier (Average)');
  await expect(issues).toHaveValue('Occasional distracting noise');
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await page.locator('#dlg').evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth)).toBe(true);
  await sound.selectOption('');
  await expect(music).toHaveValue('A-Tier (Amazing)');
  await expect(issues).toHaveValue('Occasional distracting noise');
  await expect.poll(() => saved && saved.CSV).not.toContain('C-Tier (Average)');

  await page.keyboard.press('Escape');
  await page.locator('#collection-tools summary').click();
  await page.locator('#export-btn').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#export-all').click()]);
  const backup = readFileSync(await download.path(), 'utf8');
  expect(backup).toContain('Music Classification,Sound Classification,Record Issues');
  expect(backup).toContain('A-Tier (Amazing)');
  expect(backup).toContain('Occasional distracting noise');
  expect(backup).toContain('Very Good Plus');
  expect(backup).not.toContain('S-Tier (Superb)');
});

test('record and CD cards show recording year and main label instead of release metadata', async ({ page }) => {
  const payload = {
    CSV: 'Artist,Title,release_id,Format,Label,App Main Label,Released,Recording Year Start,Recording Date Status,Collection # of Auditions,Music Classification\n' +
      'Card artist,Complete record,999123,LP,Original label,Preferred label,2020,1957,user,4,A-Tier (Amazing)\n' +
      'Card artist,Label only,999124,LP,Label alone,,2021,,unknown,,\n' +
      'Card artist,Year only,999125,LP,,,2022,1960,user,,\n' +
      'Card artist,Neither,999126,LP,,,2023,,unknown,,\n' +
      'Card artist,CD edition,999127,CD,CD label,,2024,1959,user,,\n',
    META: {}, EXTRA: {}, COVERS: {}, PORTRAITS: {}
  };
  await mockCloud(page, { payload });
  await page.goto('/hosted.html');
  const card = title => page.locator('#out .tile').filter({ has: page.locator('.ttl', { hasText: title }) });
  const record = card('Complete record');
  await expect(record.locator('.foot')).toHaveText('1957 - Preferred label');
  await expect(record).toHaveAttribute('aria-label', /1957 - Preferred label/);
  await expect(record.locator('.dots, .classification-badges')).toHaveCount(0);
  await expect(card('Label only').locator('.foot')).toHaveText('Label alone');
  await expect(card('Year only').locator('.foot')).toHaveText('1960');
  await expect(card('Neither').locator('.foot')).toHaveCount(0);
  for (const width of [320, 375, 600, 601, 768, 900, 901, 1199, 1200, 1400]) {
    await page.setViewportSize({ width, height: 800 });
    await record.scrollIntoViewIfNeeded();
    expect(await record.locator('.foot').evaluate(foot => {
      const bounds = foot.getBoundingClientRect(), card = foot.closest('.tile').getBoundingClientRect();
      return bounds.left >= card.left && bounds.right <= card.right &&
        bounds.bottom <= card.bottom && getComputedStyle(foot).textOverflow === 'ellipsis';
    })).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await record.click();
  await expect(page.getByLabel('Music classification', { exact: true })).toHaveValue('A-Tier (Amazing)');
  await page.locator('#dlg .recording-fold summary').click();
  await page.locator('#recording-year').fill('1958');
  await page.getByRole('button', { name: 'Save recording year' }).click();
  await page.keyboard.press('Escape');
  await expect(record.locator('.foot')).toHaveText('1958 - Preferred label');
  await record.click();
  await page.locator('#dlg .main-label-fold summary').click();
  await page.locator('#main-label').fill('New label');
  await page.getByRole('button', { name: 'Save main label' }).click();
  await page.keyboard.press('Escape');
  await expect(record.locator('.foot')).toHaveText('1958 - New label');
  await page.locator('#vcd').click();
  const cd = card('CD edition');
  await expect(cd.locator('.foot')).toHaveText('1959 - CD label');
  await expect(cd.locator('.dots, .classification-badges')).toHaveCount(0);
  await cd.click();
  await page.locator('#dlg .recording-fold summary').click();
  await page.getByRole('button', { name: 'Mark year unknown' }).click();
  await page.keyboard.press('Escape');
  await expect(cd.locator('.foot')).toHaveText('CD label');
});

test('mono cards display a stamp at the bottom right of the artwork', async ({ page }) => {
  const payload = {
    CSV: 'Artist,Title,release_id,Format,Collection Is Mono\n' +
      'Stamp artist,Mono record,999131,LP,Yes\n' +
      'Stamp artist,Mono without cover,999132,LP,Yes\n' +
      'Stamp artist,Stereo record,999133,LP,No\n' +
      'Stamp artist,Unknown record,999134,LP,\n' +
      'Stamp artist,Mono CD,999135,CD,Yes\n',
    META: {}, EXTRA: {}, COVERS: { '999131': HASH, '999135': HASH }, PORTRAITS: {}
  };
  await mockCloud(page, { payload });
  await page.goto('/hosted.html');
  const card = title => page.locator('#out .tile').filter({ has: page.locator('.ttl', { hasText: title }) });
  const record = card('Mono record'), placeholder = card('Mono without cover');
  await expect(record.locator('img.cover')).toBeVisible();
  await expect(placeholder.locator('.cover-placeholder')).toBeVisible();
  await expect(card('Stereo record').locator('.mono-stamp')).toHaveCount(0);
  await expect(card('Unknown record').locator('.mono-stamp')).toHaveCount(0);
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const tile of [record, placeholder]) {
      await tile.scrollIntoViewIfNeeded();
      await expect(tile.locator('.mono-stamp')).toHaveText('MONO');
      await expect(tile).toHaveAttribute('aria-label', /Mono/);
      const position = await tile.evaluate(node => {
        const artwork = node.querySelector('.cover-art').getBoundingClientRect();
        const stamp = node.querySelector('.mono-stamp').getBoundingClientRect();
        const content = node.querySelector('.content').getBoundingClientRect();
        return { right: artwork.right - stamp.right, bottom: artwork.bottom - stamp.bottom,
          aboveDetails: stamp.bottom <= content.top };
      });
      expect(position.right).toBeCloseTo(4, 0);
      expect(position.bottom).toBeCloseTo(4, 0);
      expect(position.aboveDetails).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await record.click();
  await expect(page.locator('#dlg')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('#vcd').click();
  await expect(card('Mono CD').locator('.mono-stamp')).toHaveText('MONO');
  await expect(card('Mono CD')).toHaveAttribute('aria-label', /Mono\. Open CD details\./);
});

test('record covers show the current spin count opposite the mono stamp', async ({ page }) => {
  const payload = {
    CSV: 'Artist,Title,release_id,Format,Collection Is Mono,Collection # of Auditions\n' +
      'Spin artist,Mono record,999141,LP,Yes,12\n' +
      'Spin artist,Single spin,999142,LP,No,1\n' +
      'Spin artist,Unplayed record,999143,LP,No,\n' +
      'Spin artist,CD edition,999144,CD,Yes,7\n' +
      'Spin artist,Mixed edition,999145,LP + CD,No,5\n',
    META: {}, EXTRA: {}, COVERS: { '999141': HASH }, PORTRAITS: {}
  };
  await mockCloud(page, { payload });
  await page.goto('/hosted.html');
  const card = title => page.locator('#out .tile').filter({ has: page.locator('.ttl', { hasText: title }) });
  const record = card('Mono record');
  await expect(record.locator('.spin-stamp')).toHaveText('12 spins');
  await expect(record).toHaveAttribute('aria-label', /12 spins.*Mono/);
  await expect(card('Single spin').locator('.spin-stamp')).toHaveText('1 spin');
  await expect(card('Unplayed record').locator('.spin-stamp')).toHaveText('0 spins');
  await expect(card('Unplayed record').locator('.cover-placeholder')).toBeVisible();
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await record.scrollIntoViewIfNeeded();
    const position = await record.evaluate(node => {
      const artwork = node.querySelector('.cover-art').getBoundingClientRect();
      const spins = node.querySelector('.spin-stamp').getBoundingClientRect();
      const mono = node.querySelector('.mono-stamp').getBoundingClientRect();
      return { top: spins.top - artwork.top, right: artwork.right - spins.right, separate: spins.bottom < mono.top };
    });
    expect(position.top).toBeCloseTo(4, 0);
    expect(position.right).toBeCloseTo(4, 0);
    expect(position.separate).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await record.click();
  await page.locator('#dlg [data-play="1"]').click();
  await expect(page.locator('#dlg [data-plays]')).toHaveText('13');
  await page.keyboard.press('Escape');
  await expect(record.locator('.spin-stamp')).toHaveText('13 spins');
  await page.locator('#vcd').click();
  await expect(card('CD edition').locator('.spin-stamp')).toHaveCount(0);
  await expect(card('Mixed edition').locator('.spin-stamp')).toHaveCount(0);
});

function importBackupFile(data) {
  const names = { CSV: 'CSV', META: 'DATA_META', EXTRA: 'EXTRA', COVERS: 'EMBEDDED_COVERS', PORTRAITS: 'EMBEDDED_PORTRAITS' };
  const html = Object.entries(data).map(([key, value]) => `/*<DATA:${key}>*/var ${names[key]}=${JSON.stringify(value)};/*</DATA:${key}>*/`).join('\n');
  return { name: 'collection-backup.html', mimeType: 'text/html', buffer: Buffer.from(html) };
}

test('complete HTML import restores private prices and all included categories together', async ({ page }) => {
  const manual = 'manual-' + 'b'.repeat(32);
  const desired = { '1234': '0.00', [manual]: '7.50' };
  const wishlistState = { version: 0, items: [{ artist: 'Old', title: 'Wish' }] };
  const favouritesState = { version: 0, items: ['id:999123'] };
  let savedPrices, savedCollection;
  await mockCloud(page, { prices: { '999123': '9.00' }, wishlistState, favouritesState, allowAssetRehash: true,
    onPriceSave: value => { savedPrices = value; }, onSave: value => { savedCollection = value; } });
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile')).toHaveCount(1);
  const data = {
    CSV: 'Artist,Title,release_id,Format,App Manual ID,Collection Buy Value EUR\nNew,Record,1234,LP,,0\nNew,CD,,CD,' + manual + ',7.50\n',
    META: { privateWishlist: [], privateFavourites: [], privateJournal: [] }, EXTRA: {}, COVERS: {}, PORTRAITS: {}
  };
  page.on('dialog', dialog => dialog.accept());
  await Promise.all([page.waitForEvent('load'), page.locator('#import-html-file').setInputFiles(importBackupFile(data))]);
  expect(savedPrices).toEqual(desired);
  expect(wishlistState.items).toEqual([]);
  expect(favouritesState.items).toEqual([]);
  expect(savedCollection.CSV).not.toContain('Collection Buy Value');
  expect(savedCollection.META.privateJournal).toBeUndefined();
  await page.locator('#out .tile').click();
  await page.locator('#dlg summary').filter({ hasText: 'Release details' }).click();
  await expect(page.locator('#purchase-price')).toHaveValue('0.00');
});

test('complete CSV import merges prices with records while preserving blank and unrelated prices', async ({ page }) => {
  const manual = 'manual-' + 'c'.repeat(32);
  let savedPrices, savedCollection, path;
  await mockCloud(page, { prices: { '999123': '9.00', '777': '2.00' },
    onPriceSave: value => { savedPrices = value; }, onSave: value => { savedCollection = value; },
    onCollectionRequest: value => { path = value; } });
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile')).toHaveCount(1);
  page.on('dialog', dialog => dialog.accept());
  await Promise.all([page.waitForEvent('load'), page.locator('#import-file').setInputFiles({
    name: 'complete.csv', mimeType: 'text/csv', buffer: Buffer.from(
      'Artist,Title,release_id,Format,App Manual ID,Collection Buy Value EUR\nCloud Test Artist,Cloud Test Album,999123,LP,,\nNew,Record,1234,LP,,0\nNew,CD,,CD,' + manual + ',7.50\n')
  })]);
  expect(path).toBe('/rest/v1/rpc/restore_collection');
  expect(savedPrices).toEqual({ '999123': '9.00', '777': '2.00', '1234': '0.00', [manual]: '7.50' });
  expect(savedCollection.CSV).toContain('New');
  expect(savedCollection.CSV).not.toContain('Collection Buy Value');
  await expect(page.locator('#out .tile')).toHaveCount(2);
});

test('a private-price conflict rolls back a complete CSV import', async ({ page }) => {
  let writes = 0, priceWrites = 0;
  await mockCloud(page, { priceSaveFailure: () => true,
    onSave: () => { writes++; }, onPriceSave: () => { priceWrites++; } });
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile')).toHaveCount(1);
  page.on('dialog', dialog => dialog.accept());
  await page.locator('#import-file').setInputFiles({
    name: 'conflict.csv', mimeType: 'text/csv',
    buffer: Buffer.from('Artist,Title,release_id,Format,Collection Buy Value EUR\nNew,Record,1234,LP,7.50\n')
  });
  await expect(page.locator('#cloud-status')).toContainText('Prices changed on another device');
  expect(writes).toBe(0);
  expect(priceWrites).toBe(0);
  await expect(page.locator('#out .tile')).toHaveCount(1);
});

test('legacy HTML imports without a price column leave private prices unchanged', async ({ page }) => {
  let priceWrites = 0;
  await mockCloud(page, { prices: { '999123': '9.00' }, allowAssetRehash: true, onPriceSave: () => { priceWrites++; } });
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile')).toHaveCount(1);
  const data = { CSV: 'Artist,Title,release_id,Format\nLegacy,Record,999123,LP\n', META: {}, EXTRA: {}, COVERS: {}, PORTRAITS: {} };
  page.on('dialog', dialog => dialog.accept());
  await Promise.all([page.waitForEvent('load'), page.locator('#import-html-file').setInputFiles(importBackupFile(data))]);
  expect(priceWrites).toBe(0);
  await page.locator('#out .tile').click();
  await page.locator('#dlg summary').filter({ hasText: 'Release details' }).click();
  await expect(page.locator('#purchase-price')).toHaveValue('9.00');
});

test('complete HTML imports explicitly confirm clearing an empty price snapshot', async ({ page }) => {
  let savedPrices;
  await mockCloud(page, { prices: { '999123': '9.00' }, allowAssetRehash: true, onPriceSave: value => { savedPrices = value; } });
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile')).toHaveCount(1);
  const messages = [];
  page.on('dialog', async dialog => { messages.push(dialog.message()); await dialog.accept(); });
  const file = importBackupFile({
    CSV: 'Artist,Title,release_id,Format,Collection Buy Value EUR\nCloud Test Artist,Cloud Test Album,999123,LP,\n',
    META: {}, EXTRA: {}, COVERS: {}, PORTRAITS: {}
  });
  await Promise.all([page.waitForEvent('load'), page.locator('#import-html-file').setInputFiles(file)]);
  expect(messages[0]).toContain('clearing prices absent from the backup');
  expect(savedPrices).toEqual({});
});

test('complete CSV imports honor keeping existing prices without discarding new ones', async ({ page }) => {
  let savedPrices;
  await mockCloud(page, { prices: { '999123': '9.00' }, onPriceSave: value => { savedPrices = value; } });
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile')).toHaveCount(1);
  page.on('dialog', async dialog => {
    if (dialog.message().includes('already have a purchase price')) await dialog.dismiss();
    else await dialog.accept();
  });
  await Promise.all([page.waitForEvent('load'), page.locator('#import-file').setInputFiles({
    name: 'keep-prices.csv', mimeType: 'text/csv',
    buffer: Buffer.from('Artist,Title,release_id,Format,Collection Buy Value EUR\nCloud Test Artist,Cloud Test Album,999123,LP,7.50\nNew,Record,1234,LP,0\n')
  })]);
  expect(savedPrices).toEqual({ '999123': '9.00', '1234': '0.00' });
  await expect(page.locator('#out .tile')).toHaveCount(2);
});

test('one-time price import previews matches and does not replace existing prices by default', async ({ page }) => {
  let savedPrices;
  const payload = {
    CSV: 'Artist,Title,release_id,Format\nA,First,1,LP\nA,Second,2,LP\nA,Third,3,LP\n',
    META: {}, EXTRA: {}, COVERS: {}, PORTRAITS: {}
  };
  await seedOwner(page);
  await mockCloud(page, {
    owner: true, payload, prices: { '1': '9.00' },
    onPriceSave: prices => { savedPrices = prices; }
  });
  await page.goto('/hosted.html');
  await page.locator('#collection-tools summary').click();
  await expect(page.locator('#collection-tools #import-prices-btn')).toHaveCount(0);
  await page.locator('#export-btn').click();
  await expect(page.locator('#import-prices-btn')).toBeHidden();
  await page.locator('#price-backup-options summary').click();
  await expect(page.locator('#import-prices-btn')).toBeVisible();
  const messages = [];
  page.on('dialog', async dialog => {
    messages.push(dialog.message());
    if (messages.length === 1) await dialog.dismiss();
    else await dialog.accept();
  });
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), page.locator('#import-prices-btn').click()
  ]);
  await chooser.setFiles({
    name: 'discogs.csv', mimeType: 'text/csv',
    buffer: Buffer.from('Artist,Title,release_id,Collection Buy Value €\nA,First,1,"12,34"\nA,Second,2,0\nA,Third,3,-2\nA,Unknown,4,5\n')
  });
  await expect.poll(() => savedPrices).toEqual({ '1': '9.00', '2': '0.00' });
  expect(messages[1]).toContain('1 unmatched');
  expect(messages[1]).toContain('1 invalid');
  expect(messages[1]).toContain('4 — A — Unknown');
  await page.locator('#export-close-2').click();
  await page.locator('#collection-tools summary').click();
  await page.locator('#export-btn').click();
  await expect(page.locator('#import-prices-btn')).toBeHidden();
});

test('inline purchase price fits in mobile release details', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await seedOwner(page);
  await mockCloud(page, { owner: true, prices: { '999123': '12.34' } });
  await page.goto('/hosted.html');
  await page.locator('#out .tile').click();
  await page.locator('#dlg summary').filter({ hasText: 'Release details' }).click();
  const overflow = await page.locator('#dlg .facts').evaluate(element => element.scrollWidth > element.clientWidth);
  expect(overflow).toBe(false);
  await expect(page.getByRole('textbox', { name: 'Purchase price (€)' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save price' })).toBeVisible();
});

test('owner HTML backups can restore private prices separately', async ({ page }) => {
  let savedPrices;
  await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
  await seedOwner(page);
  await mockCloud(page, { owner: true, prices: { '999123': '12.34' }, onPriceSave: prices => { savedPrices = prices; } });
  await page.goto('/hosted.html');
  await page.locator('#collection-tools summary').click();
  const [backup] = await Promise.all([page.waitForEvent('download'), page.locator('#save-html-to-btn').click()]);
  const html = readFileSync(await backup.path());
  expect(html.toString('utf8')).toContain('12.34');
  await page.locator('#out .tile').click();
  await page.locator('#dlg summary').filter({ hasText: 'Release details' }).click();
  await page.locator('#purchase-price').fill('5');
  await page.getByRole('button', { name: 'Save price' }).click();
  await expect.poll(() => savedPrices && savedPrices['999123']).toBe('5.00');
  await page.keyboard.press('Escape');
  await page.locator('#collection-tools summary').click();
  await page.locator('#export-btn').click();
  await page.locator('#price-backup-options summary').click();
  page.on('dialog', dialog => dialog.accept());
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), page.locator('#import-prices-btn').click()
  ]);
  await chooser.setFiles({ name: 'backup.html', mimeType: 'text/html', buffer: html });
  await expect.poll(() => savedPrices && savedPrices['999123']).toBe('12.34');
});

test('signed-out visitors cannot access collection data or private tools', async ({ page }) => {
  await mockCloud(page, { owner: false });
  const requests = [];
  page.on('request', request => { if (request.url().startsWith(CLOUD_ORIGIN)) requests.push(request.url()); });
  await page.goto('/hosted.html');
  await expect(page.locator('#collection-login')).toBeVisible();
  await expect(page.locator('.wrap')).toBeHidden();
  await expect(page.locator('#out .tile')).toHaveCount(0);
  await expect(page.locator('#purchase-price')).toHaveCount(0);
  expect(requests).toEqual([]);
  await page.locator('#collection-login-btn').click();
  await expect(page.locator('#cloud-login-dlg')).toBeVisible();
});

test('owner sign-out hides the collection and prevents subsequent reads', async ({ page }) => {
  await mockCloud(page);
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile')).toHaveCount(1);
  await page.locator('#collection-tools summary').click();
  await page.locator('#cloud-logout-btn').click();
  await expect(page.locator('#collection-login')).toBeVisible();
  await expect(page.locator('.wrap')).toBeHidden();
});

test('owner login unlocks the collection and authenticates artwork reads', async ({ page }) => {
  await mockCloud(page, { seedSession: false });
  const reads = [];
  page.on('request', request => {
    if (request.method() === 'GET' && /\/rest\/v1\/collection_(state|assets)\?/.test(request.url())) {
      reads.push({ url: request.url(), authorization: request.headers().authorization });
    }
  });
  await page.goto('/hosted.html');
  await expect(page.locator('#collection-login')).toBeVisible();
  expect(reads).toEqual([]);
  await page.locator('#collection-login-btn').click();
  await page.locator('#cloud-email').fill('owner@example.test');
  await page.locator('#cloud-password').fill('test-password');
  await page.locator('#cloud-login-submit').click();
  await expect(page.locator('#out .tile')).toHaveCount(1);
  await expect(page.locator('#collection-login')).toBeHidden();
  await expect(page.locator('#out .tile img')).toHaveAttribute('src', IMAGE);
  expect(reads.some(read => read.url.includes('/collection_assets'))).toBe(true);
  expect(reads.every(read => read.authorization === 'Bearer test-access')).toBe(true);
});

for (const label of ['NOTES', 'Comments']) {
  test(label + ' confirmations expire and clear when returning to the main page offline', async ({ page }) => {
    await page.clock.install();
    await page.goto(pathToFileURL(join(__dirname, '..', '..', 'index.html')).href);
    const cd = label === 'Comments';
    if (cd) await page.locator('#vcd').click();
    const item = page.locator(cd ? '#out .cd-item' : '#out .tile').first();
    await item.click();
    const notes = page.getByRole('textbox', { name: label, exact: true });
    await notes.fill('Saved confirmation regression');
    await page.clock.runFor(450);
    await expect(page.locator('#notice')).toContainText(cd ? 'Comments saved' : 'Notes saved');
    await page.clock.fastForward(4000);
    await expect(page.locator('#notice')).toBeHidden();
    await notes.fill('Saved while closing');
    await page.keyboard.press('Escape');
    await expect(page.locator('#notice')).toBeHidden();
    await item.click();
    await expect(page.getByRole('textbox', { name: label, exact: true })).toHaveValue('Saved while closing');
    await page.keyboard.press('Escape');
  });
}

test('offline price import is available under backup options', async ({ page }) => {
  await page.goto(pathToFileURL(join(__dirname, '..', '..', 'index.html')).href);
  await page.locator('#collection-tools summary').click();
  await page.locator('#export-btn').click();
  await expect(page.locator('#import-prices-btn')).toBeHidden();
  await page.locator('#price-backup-options summary').click();
  await expect(page.locator('#import-prices-btn')).toBeVisible();
});

test('owner backup is blocked when private prices cannot be loaded', async ({ page }) => {
  await seedOwner(page);
  await mockCloud(page, { owner: true, priceLoadFailure: true });
  await page.goto('/hosted.html');
  await page.locator('#out .tile').click();
  await expect(page.locator('#purchase-price')).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.locator('#collection-tools summary').click();
  await page.locator('#export-btn').click();
  await page.locator('#export-all').click();
  await expect(page.locator('#notice')).toContainText('complete backup is unavailable');
});

test('old public prices are backed up and moved before collection edits', async ({ page }) => {
  let savedPrices, savedCollection;
  const payload = {
    CSV: 'Artist,Title,release_id,Format,Collection Buy Value €\nA,Legacy,1,LP,"12,34"\n',
    META: {}, EXTRA: {}, COVERS: {}, PORTRAITS: {}
  };
  await seedOwner(page);
  await mockCloud(page, {
    owner: true, payload,
    onPriceSave: prices => { savedPrices = prices; },
    onSave: collection => { savedCollection = collection; }
  });
  await page.goto('/hosted.html');
  await page.locator('#collection-tools summary').click();
  await expect(page.locator('#move-public-prices-btn')).toBeVisible();
  const [backup] = await Promise.all([
    page.waitForEvent('download'), page.locator('#backup-public-prices-btn').click()
  ]);
  expect(readFileSync(await backup.path(), 'utf8')).toContain('12,34');
  await page.locator('#collection-tools summary').click();
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#move-public-prices-btn').click();
  await expect.poll(() => savedPrices).toEqual({ '1': '12.34' });
  await expect.poll(() => savedCollection && savedCollection.CSV).toBeTruthy();
  expect(savedCollection.CSV).not.toContain('Collection Buy Value');
  expect(savedCollection.CSV).not.toContain('12,34');
  await expect(page.locator('#move-public-prices-btn')).toBeHidden();
  await page.locator('#out .tile').click();
  await expect(page.locator('#purchase-price')).toHaveValue('12.34');
});

test('ambiguous old public prices are not removed during migration', async ({ page }) => {
  let saved = false;
  const payload = {
    CSV: 'Artist,Title,release_id,Format,Collection Buy Value €\nA,First,1,LP,5\nA,Duplicate,1,LP,8\n',
    META: {}, EXTRA: {}, COVERS: {}, PORTRAITS: {}
  };
  await seedOwner(page);
  await mockCloud(page, { owner: true, payload, onPriceSave: () => { saved = true; }, onSave: () => { saved = true; } });
  await page.goto('/hosted.html');
  await page.locator('#collection-tools summary').click();
  let warning;
  page.once('dialog', async dialog => { warning = dialog.message(); await dialog.dismiss(); });
  await page.locator('#move-public-prices-btn').click();
  expect(warning).toContain('duplicate');
  expect(warning).toContain('will NOT be saved');
  expect(saved).toBe(false);
  await expect(page.locator('#move-public-prices-btn')).not.toHaveAttribute('hidden', '');
});

async function openAddDialog(page, mode = 'cd') {
  const button = page.locator(mode === 'cd' ? '#out [data-add-cd]' : '#out [data-add-record]');
  if (!(await button.isVisible())) await page.locator(mode === 'cd' ? '#vcd' : '#vgrid').click();
  await button.click();
}

function cdRelease(id = 888111, name = 'CD') {
  return {
    id, title: 'Barcode Test Album', artists: [{ name: 'Barcode Test Artist' }],
    labels: [{ name: 'Barcode Test Label', catno: 'CD-123' }],
    formats: [{ name, qty: '2', descriptions: ['Album'] }],
    year: 2001, country: 'Europe', genres: ['Jazz'], styles: ['Modal'],
    identifiers: [{ type: 'Barcode', value: '4006381333931' }],
    tracklist: [{ position: '1-1', title: 'Barcode Test Track', type_: 'track' }],
    images: [{ uri: IMAGE }]
  };
}

async function mockCdDiscogs(page, { search, release, onSearch } = {}) {
  await page.route('**/.netlify/functions/discogs?**', async route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has('barcode') && onSearch) onSearch(params);
    let body;
    if (params.has('status')) body = { discogsToken: true, ai: false };
    else if (params.has('barcode')) body = search ? await search(params) : {
      pagination: { page: 1, pages: 1, items: 2 },
      results: [888111, 888112].map((id, index) => ({
        id, type: 'release', title: 'Barcode Test Artist - Barcode Test Album',
        format: [params.get('format') || 'CD', 'Album'], label: ['Barcode Test Label'], catno: 'CD-123',
        year: 2001 + index, country: index ? 'US' : 'Europe'
      }))
    };
    else if (params.has('id')) body = release ? await release(params.get('id')) : cdRelease(Number(params.get('id')));
    else body = {};
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
}

async function openReleaseInformation(page) {
  const tools = page.locator('#collection-tools > summary');
  if (!(await tools.isVisible())) await page.locator('#mobile-more > summary').click();
  if (!(await page.locator('#details-btn').isVisible())) await tools.click();
  await page.locator('#details-btn').click();
}

test('Wishlist view shares saved albums with Discovery and other devices', async ({ page, browser }) => {
  const recommendations = [1, 2, 3].map(n => ({ artist: 'Wishlist Artist ' + n, title: 'Wishlist Album ' + n, reason: 'Matches the clue' }));
  const wishlistState = { version: 0, items: [] };
  await seedOwner(page);
  await mockCloud(page, { owner: true, wishlistState });
  await page.route('**/.netlify/functions/discovery**', async route => {
    const body = route.request().method() === 'POST'
      ? { jobId: '1999999999999-' + 'c'.repeat(48) }
      : { status: 'complete', recommendations };
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile')).toHaveCount(1);
  await page.locator('#q').fill('Cloud');
  await expect(page).toHaveURL(/q=Cloud/);
  await page.locator('#vwishlist').click();
  await expect(page.locator('#wishlist-view')).toBeVisible();
  await expect(page.locator('#q')).toBeHidden();
  await expect(page.locator('#wishlist-view-list')).toContainText('Your wishlist is empty');
  await expect(page).toHaveURL(/view=wishlist/);
  await page.locator('#wishlist-discover').click();
  await page.locator('#discovery-key-1').fill('jazz');
  await page.locator('#discovery-submit').click();
  await expect(page.locator('#discovery-results li').first().locator('a')).toHaveText(['Search YouTube']);
  await page.locator('#discovery-results li').first().getByRole('button', { name: /Save to wishlist/ }).click();
  await page.locator('#discovery-wishlist summary').click();
  await expect(page.locator('#discovery-wishlist-list')).toContainText('Wishlist Album 1');
  await expect(page.locator('#discovery-wishlist-list a')).toHaveText(['Search YouTube']);
  await page.locator('#discovery-close').click();
  await expect(page.locator('#wishlist-view-list')).toContainText('Wishlist Album 1');
  await expect(page.locator('#wishlist-view-list a')).toHaveText(['Search YouTube']);
  await expect(page.locator('#wishlist-view-total')).toHaveText('1 album');
  await page.reload();
  await expect(page.locator('#wishlist-view-list')).toContainText('Wishlist Album 1');
  const otherContext = await browser.newContext();
  try {
    const other = await otherContext.newPage();
    await seedOwner(other);
    await mockCloud(other, { owner: true, wishlistState });
    await other.goto('/hosted.html');
    await expect(other.locator('#out .tile')).toHaveCount(1);
    await other.locator('#vwishlist').click();
    await expect(other.locator('#wishlist-view-list')).toContainText('Wishlist Album 1');
  } finally { await otherContext.close(); }
  await page.locator('#wishlist-view-list').getByRole('button', { name: 'Remove from wishlist: Wishlist Album 1' }).click();
  await expect(page.locator('#wishlist-view-list')).toContainText('Your wishlist is empty');
  await expect(page.locator('#wishlist-view-title')).toBeFocused();
  await page.locator('#wishlist-discover').click();
  await page.locator('#discovery-wishlist summary').click();
  await expect(page.locator('#discovery-wishlist-list')).toContainText('Your wishlist is empty');
  await page.locator('#discovery-close').click();

  await page.setViewportSize({ width: 700, height: 844 });
  await expect(page.locator('.seg button:visible')).toHaveText(['Records', 'CDs', 'Favourites', 'Artists', 'Labels', 'Jazz styles', 'Wishlist', 'Table'], { useInnerText: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(700);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#mobile-more > summary').click();
  await expect(page.locator('#mobile-more #vwishlist')).toBeVisible();
  await expect(page.locator('#mobile-more')).toHaveAttribute('data-view', 'wishlist');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.locator('#vgrid').click();
  await expect(page.locator('#q')).toHaveValue('Cloud');
});

function wishlistItem(artist, title) {
  return { artist, title, reason: 'Matches the clue', keys: ['jazz'], savedAt: '2026-01-01T00:00:00.000Z' };
}

test('Discovery checks exact Discogs matches without treating AI reasons as verified', async ({ page }) => {
  const wishlistState = { version: 0, items: [wishlistItem('Exact Artist', 'Exact Album'), wishlistItem('Other Artist', 'No Match')] };
  await seedOwner(page);
  await mockCloud(page, { owner: true, wishlistState });
  let checks = 0;
  await page.route('**/.netlify/functions/discogs?**', async route => {
    const url = new URL(route.request().url());
    if (url.searchParams.has('status')) return route.fulfill({ json: { discogsToken: true, ai: true } });
    checks++;
    await route.fulfill({ json: { results: [
      { type: 'master', id: 12345, title: 'Exact Artist - Exact Album' }
    ] } });
  });
  await page.goto('/hosted.html');
  await page.locator('#vwishlist').click();
  expect(checks).toBe(0);
  const exact = page.locator('#wishlist-view-list > li').filter({ hasText: 'Exact Album' });
  await exact.getByRole('button', { name: 'Check Discogs: Exact Artist — Exact Album' }).click();
  await expect(exact.getByRole('link', { name: 'Discogs album' })).toHaveAttribute('href', 'https://www.discogs.com/master/12345');
  await expect(exact).toContainText('AI explanation is not verified');
  const other = page.locator('#wishlist-view-list > li').filter({ hasText: 'No Match' });
  await other.getByRole('button', { name: 'Check Discogs: Other Artist — No Match' }).click();
  await expect(other).toContainText('No exact Discogs match');
});

test('wishlist migration merges existing browser data once and detects conflicts', async ({ page }) => {
  const duplicate = wishlistItem('Shared Artist', 'Shared Album');
  const local = wishlistItem('Local Artist', 'Local Album');
  const wishlistState = { version: 2, items: [duplicate] };
  await seedOwner(page);
  await page.addInitScript(items => {
    if (!sessionStorage.getItem('wishlist-test-seeded')) {
      localStorage.setItem('rcDiscoveryWishlist_v1', JSON.stringify(items));
      sessionStorage.setItem('wishlist-test-seeded', '1');
    }
  }, [duplicate, local]);
  await mockCloud(page, { owner: true, wishlistState });
  await page.goto('/hosted.html');
  await page.locator('#vwishlist').click();
  await expect(page.locator('#wishlist-view-list')).toContainText('Local Album');
  expect(wishlistState.items).toEqual([duplicate, local]);
  expect(await page.evaluate(() => localStorage.getItem('rcDiscoveryWishlist_v1'))).toBeNull();
  await page.getByRole('button', { name: 'Remove from wishlist: Local Album' }).click();
  await expect.poll(() => wishlistState.items.length).toBe(1);
  await page.reload();
  await expect(page.locator('#stats')).toContainText('artists');
  await page.locator('#vwishlist').click();
  await expect(page.locator('#wishlist-view-list')).toContainText('Shared Album');
  await expect(page.locator('#wishlist-view-list')).not.toContainText('Local Album');
  wishlistState.version++;
  await page.getByRole('button', { name: 'Remove from wishlist: Shared Album' }).click();
  await expect(page.locator('#wishlist-view-list')).toContainText('Wishlist changed on another device');
  expect(wishlistState.items).toEqual([duplicate]);
});

test('wishlist migration failure preserves browser data and signed-out visitors cannot see it', async ({ page }) => {
  const local = wishlistItem('Private Artist', 'Private Album');
  await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
  await page.addInitScript(item => localStorage.setItem('rcDiscoveryWishlist_v1', JSON.stringify([item])), local);
  await mockCloud(page, { owner: false });
  let requests = 0;
  page.on('request', request => { if (request.url().includes('/collection_wishlist')) requests++; });
  await page.goto('/hosted.html');
  await expect(page.locator('#collection-login')).toBeVisible();
  await expect(page.locator('#vwishlist')).toBeHidden();
  await expect(page.locator('#wishlist-view-list')).not.toContainText('Private Album');
  expect(requests).toBe(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('rcDiscoveryWishlist_v1')))).toEqual([local]);
  await expect(page.locator('#save-html-to-btn')).toBeHidden();

  await seedOwner(page);
  await mockCloud(page, { owner: true, wishlistSaveFailure: true });
  await page.reload();
  await expect(page.locator('#stats')).toContainText('artists');
  await page.locator('#vwishlist').click();
  await expect(page.locator('#wishlist-view-list')).toContainText('Could not load or migrate');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('rcDiscoveryWishlist_v1')))).toEqual([local]);
});

test('wishlist migration confirms a save when its response is lost', async ({ page }) => {
  const local = wishlistItem('Local Artist', 'Confirmed Album');
  const wishlistState = { version: 0, items: [] };
  await seedOwner(page);
  await page.addInitScript(item => localStorage.setItem('rcDiscoveryWishlist_v1', JSON.stringify([item])), local);
  await mockCloud(page, { owner: true, wishlistState, wishlistSaveFailure: 'afterCommit' });
  await page.goto('/hosted.html');
  await expect(page.locator('#stats')).toContainText('artists');
  await page.locator('#vwishlist').click();
  await expect(page.locator('#wishlist-view-list')).toContainText('Confirmed Album');
  expect(wishlistState.items).toEqual([local]);
  expect(await page.evaluate(() => localStorage.getItem('rcDiscoveryWishlist_v1'))).toBeNull();
});

test('owner HTML backup is blocked when the private wishlist cannot load', async ({ page }) => {
  await seedOwner(page);
  await mockCloud(page, { owner: true, wishlistLoadFailure: true });
  await page.goto('/hosted.html');
  await expect(page.locator('#stats')).toContainText('artists');
  await page.locator('#collection-tools summary').click();
  await page.locator('#save-html-to-btn').click();
  await expect(page.locator('#notice')).toContainText('Private wishlist is unavailable');
});

test('owner HTML backup restores wishlist without publishing it', async ({ page, browser }, testInfo) => {
  const saved = wishlistItem('Backup Artist', 'Backup Album');
  const wishlistState = { version: 0, items: [saved] };
  let publicSave;
  await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
  await seedOwner(page);
  await mockCloud(page, { owner: true, wishlistState, allowAssetRehash: true, onSave: payload => { publicSave = payload; } });
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile')).toHaveCount(1);
  await page.locator('#collection-tools summary').click();
  const [backup] = await Promise.all([page.waitForEvent('download'), page.locator('#save-html-to-btn').click()]);
  const backupPath = testInfo.outputPath('wishlist-backup.html');
  await backup.saveAs(backupPath);
  expect(readFileSync(backupPath, 'utf8')).toContain('Backup Album');
  await page.locator('#vwishlist').click();
  await page.getByRole('button', { name: 'Remove from wishlist: Backup Album' }).click();
  await expect.poll(() => wishlistState.items.length).toBe(0);
  page.on('dialog', dialog => dialog.accept());
  await Promise.all([page.waitForEvent('load'), page.locator('#import-html-file').setInputFiles(backupPath)]);
  await page.locator('#vwishlist').click();
  await expect(page.locator('#wishlist-view-list')).toContainText('Backup Album');
  expect(wishlistState.items).toEqual([saved]);
  expect(publicSave.META.privateWishlist).toBeUndefined();
  expect(JSON.stringify(publicSave)).not.toContain('Backup Album');

  const offline = await browser.newContext();
  try {
    const localPage = await offline.newPage();
    await localPage.goto(pathToFileURL(backupPath).href);
    await localPage.locator('#vwishlist').click();
    await expect(localPage.locator('#wishlist-view-list')).toContainText('Backup Album');
    await localPage.evaluate(item => localStorage.setItem('rcDiscoveryWishlist_v1', JSON.stringify([item])), wishlistItem('Other', 'Other Album'));
    await localPage.locator('#vgrid').click();
    await localPage.locator('#vwishlist').click();
    await expect(localPage.locator('#wishlist-view-list')).toContainText('Other Album');
    localPage.on('dialog', dialog => dialog.accept());
    await Promise.all([localPage.waitForEvent('load'), localPage.locator('#import-html-file').setInputFiles(backupPath)]);
    await localPage.locator('#vwishlist').click();
    await expect(localPage.locator('#wishlist-view-list')).toContainText('Backup Album');
  } finally { await offline.close(); }
});

test('failed atomic HTML restore leaves every private category unchanged', async ({ page }, testInfo) => {
  const favouritesState = { version: 0, items: ['id:999123'] };
  const wishlistState = { version: 0, items: [wishlistItem('Mock', 'Backup Album')] };
  const journalState = { version: 0, items: [{ id: 'a'.repeat(32), key: 'id:999123', artist: 'Mock', title: 'Backup Album', at: '2026-01-01T00:00:00.000Z' }] };
  let writes = 0;
  await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
  await mockCloud(page, { favouritesState, wishlistState, journalState, allowAssetRehash: true, onSave: () => { writes++; } });
  await page.goto('/hosted.html');
  await page.locator('#collection-tools summary').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#save-html-to-btn').click()]);
  const backup = testInfo.outputPath('atomic-restore.html');
  await download.saveAs(backup);
  for (const state of [favouritesState, wishlistState, journalState]) { state.items = []; state.version++; }
  await page.route(CLOUD_ORIGIN + '/rest/v1/rpc/restore_collection', route => route.fulfill({
    status: 409, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
    body: JSON.stringify({ code: '40001', message: 'Journal version conflict' })
  }));
  page.on('dialog', dialog => dialog.accept());
  await page.locator('#import-html-file').setInputFiles(backup);
  await expect(page.locator('#notice-message')).toContainText('all-or-nothing');
  for (const state of [favouritesState, wishlistState, journalState]) expect(state).toEqual({ version: 1, items: [] });
  expect(writes).toBe(0);
});

test('owner sign-out locks other tabs and closes their private record dialogs', async ({ page }) => {
  await mockCloud(page);
  await page.goto('/hosted.html');
  const other = await page.context().newPage();
  try {
    await mockCloud(other);
    await other.goto('/hosted.html');
    await other.locator('#out .tile').click();
    await expect(other.locator('#dlg')).toBeVisible();
    await page.locator('#collection-tools summary').click();
    await page.locator('#cloud-logout-btn').click();
    await expect(other.locator('#collection-login')).toBeVisible();
    await expect(other.locator('#dlg')).toBeHidden();
    await expect(other.locator('#out .tile')).toBeHidden();
    await expect(other.locator('#collection-login-status')).toContainText('another tab');
  } finally { await other.close(); }
});

test('automatic backup restore replaces collection and all private categories', async ({ page }) => {
  const journalState = { version: 0, items: [] }, favouritesState = { version: 0, items: [] }, wishlistState = { version: 0, items: [] };
  const snapshot = {
    collection: { ...collectionPayload(), CSV: CSV.replace('Cloud Test Album', 'Restored Album') },
    prices: { 999123: '4.50' }, favourites: ['id:999123'], wishlist: [wishlistItem('Mock', 'Restored Wish')],
    journal: [{ id: 'd'.repeat(32), key: 'id:999123', artist: 'Mock', title: 'Restored Album', at: '2026-01-01T00:00:00.000Z' }]
  };
  await mockCloud(page, { journalState, favouritesState, wishlistState,
    backups: [{ id: 1, created_at: '2026-01-01T00:00:00.000Z', collection_version: 1, snapshot }] });
  await page.goto('/hosted.html');
  await page.locator('#collection-tools summary').click();
  await page.locator('#backups-btn').click();
  await expect(page.locator('#backups-list li')).toHaveCount(1);
  page.once('dialog', dialog => dialog.accept());
  await Promise.all([page.waitForEvent('load'), page.locator('#backups-list button').click()]);
  await expect(page.locator('#out')).toContainText('Restored Album');
  expect(journalState.items).toEqual(snapshot.journal);
  expect(favouritesState.items).toEqual(snapshot.favourites);
  expect(wishlistState.items).toEqual(snapshot.wishlist);
  await page.locator('#out .tile').click();
  await expect(page.locator('#dlg .phono-note')).toHaveCount(0);
  await expect(page.locator('#dlg [data-play="1"]')).toBeVisible();
});

test('browser artwork cache enforces item and byte limits without deleting local backups or covers', async ({ page }) => {
  await mockCloud(page);
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile')).toHaveCount(1);
  await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('records-collection');
    request.onsuccess = () => {
      const db = request.result, tx = db.transaction(['cloud-artwork', 'images'], 'readwrite');
      const cache = tx.objectStore('cloud-artwork'); cache.clear();
      for (let i = 0; i < 150; i++) cache.put({ content: 'data:image/png;base64,AAAA', usedAt: i }, 'old' + i);
      tx.objectStore('images').put('local cover', 'cover:manual-test');
      tx.objectStore('images').put({ marker: 'backup' }, 'collection-html-backup');
      tx.oncomplete = () => { db.close(); resolve(); }; tx.onerror = () => reject(tx.error);
    };
  }));
  await mockCloud(page, { payload: { ...collectionPayload(), COVERS: { 999123: 'f'.repeat(64) } } });
  await page.reload();
  await expect(page.locator('#out .tile img').first()).toHaveJSProperty('naturalWidth', 1);
  const read = () => page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('records-collection');
    request.onsuccess = () => {
      const db = request.result, tx = db.transaction(['cloud-artwork', 'images'], 'readonly'), cache = tx.objectStore('cloud-artwork');
      const entries = cache.getAll(), oldest = cache.get('old0'), cover = tx.objectStore('images').get('cover:manual-test');
      const backup = tx.objectStore('images').get('collection-html-backup');
      tx.oncomplete = () => { db.close(); resolve({ count: entries.result.length,
        bytes: entries.result.reduce((sum, entry) => sum + entry.content.length * 2, 0),
        oldest: !!oldest.result, cover: cover.result, backup: backup.result }); };
      tx.onerror = () => reject(tx.error);
    };
  }));
  await expect.poll(async () => (await read()).count).toBeLessThanOrEqual(150);
  expect((await read()).oldest).toBe(false);
  await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('records-collection');
    request.onsuccess = () => {
      const db = request.result, tx = db.transaction('cloud-artwork', 'readwrite'), cache = tx.objectStore('cloud-artwork');
      cache.clear();
      for (let i = 0; i < 14; i++) cache.put({ content: 'data:image/png;base64,' + 'A'.repeat(1024 * 1024), usedAt: i }, 'large' + i);
      tx.oncomplete = () => { db.close(); resolve(); }; tx.onerror = () => reject(tx.error);
    };
  }));
  await mockCloud(page, { payload: { ...collectionPayload(), COVERS: { 999123: 'e'.repeat(64) } } });
  await page.reload();
  await expect(page.locator('#out .tile img').first()).toHaveJSProperty('naturalWidth', 1);
  const cache = await read();
  expect(cache.bytes).toBeLessThanOrEqual(24 * 1024 * 1024);
  expect(cache.cover).toBe('local cover');
  expect(cache.backup).toEqual({ marker: 'backup' });
});

test('quota failure clears only disposable artwork and retries pending recovery', async ({ page }) => {
  let saved;
  await mockCloud(page, { onSave: payload => { saved = payload; } });
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile img').first()).toHaveJSProperty('naturalWidth', 1);
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    window.restoreCachePut = () => { IDBObjectStore.prototype.put = original; };
    IDBObjectStore.prototype.put = function (value, key) {
      if (key === 'collection-cloud-pending-v1' && !window.cacheQuotaTriggered) {
        window.cacheQuotaTriggered = true; throw new DOMException('Quota exceeded', 'QuotaExceededError');
      }
      return original.call(this, value, key);
    };
  });
  await page.locator('#out .tile').click();
  await page.locator('#dlg textarea[data-edit="recordNotes"]').fill('Recovery survived quota');
  await expect.poll(() => saved && saved.CSV).toContain('Recovery survived quota');
  expect(await page.evaluate(() => window.cacheQuotaTriggered)).toBe(true);
  await page.evaluate(() => { window.restoreCachePut(); delete window.restoreCachePut; });
});

test('an atomic play save failure survives reload and retries the original entry without logging twice', async ({ page }) => {
  const journalState = { version: 0, items: [] };
  let attemptedEntry;
  await mockCloud(page, { journalState });
  await page.goto('/hosted.html');
  await page.route(CLOUD_ORIGIN + '/rest/v1/rpc/save_collection*', async route => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    if (route.request().url().endsWith('save_collection_journal')) return route.fallback();
    const operation = route.request().postDataJSON().play_operation;
    if (operation && operation.add && !attemptedEntry) attemptedEntry = operation.add;
    return route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'Collection save unavailable' }) });
  });
  await page.locator('#out .tile').click();
  await page.locator('#dlg [data-play="1"]').click();
  await expect(page.locator('#notice-message')).toContainText('Do not log it again');
  await expect(page.locator('#dlg [data-plays]')).toHaveText('1');
  expect(journalState.items).toHaveLength(0);
  await expect(page.locator('#cloud-status')).toContainText('Not saved to cloud');
  await page.reload();
  await expect(page.locator('#out .tile')).toHaveCount(1);
  await expect(page.locator('#cloud-status')).toContainText('Recovered unsaved changes');
  expect(journalState.items).toHaveLength(0);
  await page.unroute(CLOUD_ORIGIN + '/rest/v1/rpc/save_collection*');
  await page.locator('#collection-tools summary').click();
  await page.locator('#cloud-save-btn').click();
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud');
  expect(journalState.items).toEqual([attemptedEntry]);
  await page.locator('#out .tile').click();
  await expect(page.locator('#dlg [data-plays]')).toHaveText('1');
});

test('Discovery uses all favourite records and CDs without sending the rest of the collection', async ({ page }) => {
  const rows = Array.from({ length: 5 }, (_, i) =>
    `Favourite Artist ${i},Favourite Album ${i},${991600 + i},${i === 4 ? 'CD' : 'LP'}`);
  const payload = {
    CSV: 'Artist,Title,release_id,Format\n' + rows.join('\n') + '\nOther Artist,Other Album,991700,LP\n',
    META: {}, EXTRA: {}, COVERS: {}, PORTRAITS: {}
  };
  const favouritesState = { version: 0, items: rows.map((_, i) => 'id:' + (991600 + i)) };
  const recommendations = [1, 2, 3].map(n => ({ artist: 'New Artist ' + n, title: 'New Album ' + n, reason: 'Matches your favourites' }));
  let submitted;
  await seedOwner(page);
  await mockCloud(page, { owner: true, payload, favouritesState });
  await page.route('**/.netlify/functions/discovery**', async route => {
    if (route.request().method() === 'POST') {
      submitted = route.request().postDataJSON();
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ jobId: '1999999999999-' + 'b'.repeat(48) }) });
    } else {
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ status: 'complete', recommendations }) });
    }
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/hosted.html');
  await page.locator('#mobile-more > summary').click();
  await openBrowseControls(page);
  await page.locator('#discovery-btn').click();
  await page.locator('#discovery-source').selectOption('favourites');
  await expect(page.locator('#discovery-clues')).toBeHidden();
  await expect(page.locator('#discovery-favourites-info')).toContainText('sent to the configured AI service');
  await page.locator('#discovery-submit').click();
  await expect(page.locator('#discovery-results li')).toHaveCount(3);
  expect(submitted).toEqual({ favourites: rows.map((_, i) => ({ artist: 'Favourite Artist ' + i, title: 'Favourite Album ' + i })) });
  await page.locator('#discovery-results li').first().getByRole('button', { name: /Save to wishlist/ }).click();
  await page.locator('#discovery-wishlist summary').click();
  await expect(page.locator('#discovery-wishlist-list')).toContainText('Clues: Favourites (5 albums)');
  await page.locator('#discovery-source').selectOption('clues');
  await expect(page.locator('#discovery-key-1')).toBeVisible();
  await expect(page.locator('#discovery-key-1')).toHaveAttribute('required', '');
});

test('Discovery reports empty or unavailable favourites without submitting', async ({ page, browser }) => {
  let submissions = 0;
  await seedOwner(page);
  await mockCloud(page, { owner: true });
  await page.route('**/.netlify/functions/discovery**', async route => { submissions++; await route.abort(); });
  await page.goto('/hosted.html');
  await openBrowseControls(page);
  await page.locator('#discovery-btn').click();
  await page.locator('#discovery-source').selectOption('favourites');
  await page.locator('#discovery-submit').click();
  await expect(page.locator('#discovery-status')).toContainText('Add albums to your favourites first');
  expect(submissions).toBe(0);
  await mockCloud(page, { owner: true, favouritesState: { version: 0, items: ['id:999999'] } });
  await page.reload();
  await openBrowseControls(page);
  await page.locator('#discovery-btn').click();
  await page.locator('#discovery-source').selectOption('favourites');
  await page.locator('#discovery-submit').click();
  await expect(page.locator('#discovery-status')).toContainText('Some favourites are missing');
  expect(submissions).toBe(0);
  const guest = await browser.newPage();
  try {
    await mockCloud(guest, { owner: false });
    await guest.route('**/.netlify/functions/discovery**', async route => { submissions++; await route.abort(); });
    await guest.goto('/hosted.html');
    await expect(guest.locator('#collection-login')).toBeVisible();
    await expect(guest.locator('#discovery-btn')).toBeHidden();
    expect(submissions).toBe(0);
  } finally { await guest.close(); }
});

test('Discovery reveals optional clues one at a time and submits them', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let releaseFirst, requests = [];
  const gate = new Promise(resolve => { releaseFirst = resolve; });
  const recommendations = [1, 2, 3].map(n => ({ artist: 'Clue Artist ' + n, title: 'Clue Album ' + n, reason: 'Matches the clues' }));
  await mockCloud(page);
  await page.route('**/.netlify/functions/discovery**', async route => {
    if (route.request().method() === 'POST') {
      requests.push(route.request().postDataJSON().keys);
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ jobId: '1999999999999-' + 'b'.repeat(48) }) });
      return;
    }
    if (requests.length === 1) await gate;
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ status: 'complete', recommendations }) });
  });
  await page.goto('/hosted.html');
  await page.locator('#mobile-more > summary').click();
  await openBrowseControls(page);
  await page.locator('#discovery-btn').click();
  const add = page.getByRole('button', { name: 'Add another clue' });
  await expect(page.locator('#discovery-key-1')).toBeVisible();
  await expect(page.locator('#discovery-key-2')).toBeHidden();
  await expect(page.locator('#discovery-key-3')).toBeHidden();
  await page.locator('#discovery-key-1').fill('jazz');
  await page.locator('#discovery-submit').click();
  await expect(add).toBeDisabled();
  releaseFirst();
  await expect(add).toBeEnabled();
  await add.click();
  await expect(page.locator('#discovery-key-2')).toBeFocused();
  await expect(page.locator('#discovery-key-3')).toBeHidden();
  await page.locator('#discovery-key-2').fill('Bill Evans');
  await add.click();
  await expect(page.locator('#discovery-key-3')).toBeFocused();
  await expect(add).toBeHidden();
  await page.locator('#discovery-key-3').fill('modal jazz');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.locator('#discovery-close').click();
  if (!(await page.locator('#discovery-btn').isVisible())) await page.locator('#mobile-more > summary').click();
  await openBrowseControls(page);
  await page.locator('#discovery-btn').click();
  await expect(page.locator('#discovery-key-2')).toHaveValue('Bill Evans');
  await expect(page.locator('#discovery-key-3')).toHaveValue('modal jazz');
  await page.locator('#discovery-submit').click();
  await expect.poll(() => requests.length).toBe(2);
  expect(requests).toEqual([['jazz'], ['jazz', 'Bill Evans', 'modal jazz']]);
  await expect(page.locator('#discovery-status')).toContainText('Three albums to explore');
});

test('Discovery continues while closed and retains earlier results after a failed search', async ({ page }) => {
  const firstResults = [1, 2, 3].map(n => ({ artist: 'First Artist ' + n, title: 'First Album ' + n, reason: 'First match' }));
  const nextResults = [1, 2, 3].map(n => ({ artist: 'Next Artist ' + n, title: 'Next Album ' + n, reason: 'Next match' }));
  let releaseFirst, releaseFailure, attempt = 0;
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });
  const failureGate = new Promise(resolve => { releaseFailure = resolve; });
  await seedOwner(page);
  await mockCloud(page, { owner: true });
  await page.route('**/.netlify/functions/discovery**', async route => {
    if (route.request().method() === 'POST') {
      attempt++;
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ jobId: '1999999999999-' + 'a'.repeat(48) }) });
      return;
    }
    if (attempt === 1) await firstGate;
    if (attempt === 2) await failureGate;
    const body = attempt === 2 ? { status: 'failed', error: 'Test discovery failure' } :
      { status: 'complete', recommendations: attempt === 1 ? firstResults : nextResults };
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.goto('/hosted.html');
  await openBrowseControls(page);
  await page.locator('#discovery-btn').click();
  const dialog = page.locator('#discovery-dlg'), results = page.locator('#discovery-results');
  await page.locator('#discovery-key-1').fill('jazz');
  await page.locator('#discovery-submit').click();
  await page.locator('#discovery-close').click();
  await expect(page.locator('#discovery-btn')).toHaveText('Discovery · Searching');
  await expect(page.locator('#browse-status')).toHaveText('Discovery · Searching');
  await page.locator('#q').fill('Cloud');
  await expect(page.locator('#out')).toContainText('Cloud Test Album');
  await openBrowseControls(page);
  await page.locator('#discovery-btn').click();
  await expect(page.locator('#discovery-submit')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  releaseFirst();
  await expect(page.locator('#discovery-btn')).toHaveText('Discovery · Ready');
  await expect(page.locator('#browse-status')).toHaveText('Discovery · Ready');
  await openBrowseControls(page);
  await page.locator('#discovery-btn').click();
  await expect(results.locator('li')).toHaveCount(3);
  await expect(results).toContainText('First Album 1');

  await page.locator('#discovery-key-1').fill('ambient');
  await page.locator('#discovery-submit').click();
  await expect(results).toContainText('First Album 1');
  await results.locator('li').first().getByRole('button', { name: /Save to wishlist/ }).click();
  await page.locator('#discovery-wishlist summary').click();
  await expect(page.locator('#discovery-wishlist-list')).toContainText('Clues: jazz');
  await page.locator('#discovery-close').click();
  releaseFailure();
  await expect(page.locator('#discovery-btn')).toHaveText('Discovery · Check');
  await openBrowseControls(page);
  await page.locator('#discovery-btn').click();
  await expect(page.locator('#discovery-status')).toContainText('Test discovery failure');
  await expect(results).toContainText('First Album 1');
  await page.locator('#discovery-submit').click();
  await expect(results).toContainText('Next Album 1');
  await expect(results).not.toContainText('First Album 1');
  await expect(page.locator('#discovery-wishlist-list')).toContainText('Clues: jazz');
});

test('Jazz explorer uses owned records, saved covers and recording dates', async ({ page }) => {
  const payload = {
    CSV: 'Artist,Title,release_id,Format,CollectionFolder,Year,Recording Year Start,Recording Year End,Recording Date Status,Jazz Style Override\n' +
      'A Artist,Later session,777201,LP,Jazz,2020,1965,1965,user,"[""modal""]"\n' +
      'M Artist,Unknown session,777202,LP,Jazz,1940,,,unknown,"[""modal""]"\n' +
      'Z Artist,Earlier session,777203,LP,Jazz,2022,1950,1950,user,"[""modal"",""hard-bop""]"\n' +
      'A Artist,Later session,777204,CD,Jazz,2000,,,unknown,"[""modal""]"\n',
    META: {}, EXTRA: {}, COVERS: { '777201': HASH }, PORTRAITS: {}
  };
  await mockCloud(page, { payload });
  await page.goto('/hosted.html#view=jazz&style=modal');
  await expect(page.locator('.jazz-card')).toHaveCount(3);
  await expect(page.locator('.jazz-hero-foot')).toContainText('3 albums in your collection');
  await expect(page.locator('.jazz-card .record-title')).toHaveText(['Later session', 'Unknown session', 'Earlier session']);
  await page.locator('.jazz-card img').scrollIntoViewIfNeeded();
  await expect(page.locator('.jazz-card img')).toHaveAttribute('src', IMAGE);
  for (const width of [320, 390, 600]) {
    await page.setViewportSize({ width, height: 844 });
    const row = await page.locator('.jazz-card').evaluateAll(cards => cards.map(card => {
      const { top, left, right } = card.getBoundingClientRect();
      return { top, left, right };
    }));
    expect(row.every(card => Math.abs(card.top - row[0].top) < 1)).toBe(true);
    expect(row[0].right).toBeLessThan(row[1].left);
    expect(row[1].right).toBeLessThan(row[2].left);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator('#jazz-album-sort').selectOption('year');
  await expect(page.locator('.jazz-card .record-title')).toHaveText(['Earlier session', 'Later session', 'Unknown session']);
  await expect(page.locator('.jazz-card-date').first()).toContainText('Recorded 1950');
  await page.locator('.jazz-card').first().click();
  await expect(page.locator('#dlg')).toBeVisible();
  await expect(page.locator('#dlg')).toContainText('Earlier session');
  await page.keyboard.press('Escape');
  await page.locator('#jazz-album-sort').selectOption('artist');
  await expect(page.locator('.jazz-card .record-title').first()).toHaveText('Later session');
  await page.locator('.jazz-choice[data-jazz-select="hard-bop"]').click();
  await expect(page.locator('.jazz-card .record-title')).toHaveText(['Earlier session']);
  await page.goBack();
  await expect(page.locator('#jazz-style-name')).toHaveText('Modal jazz');
  await page.reload();
  await expect(page.locator('#jazz-style-name')).toHaveText('Modal jazz');
});

test('Jazz explorer shows each album once across editions and media without changing collection entries', async ({ page }) => {
  const payload = {
    CSV: 'Artist,Title,release_id,Format,CollectionFolder,Jazz Style Override\n' +
      'Miles Davis,Kind Of Blue,777211,LP,Jazz,"[""modal""]"\n' +
      'Miles Davis,Kind of Blue,777212,CD,Jazz,"[""modal""]"\n' +
      'Miles Davis,Kind Of Blue,777213,LP,Jazz,"[""hard-bop""]"\n' +
      'Miles Davis,Kind Of Blue,777214,LP,Jazz,[]\n' +
      'Other Artist,Kind Of Blue,777215,CD,Jazz,"[""modal""]"\n' +
      'Solo Artist,CD Exclusive,777216,CD,Jazz,"[""modal""]"\n' +
      'Solo Artist,Session (1),777217,LP,Jazz,"[""modal""]"\n' +
      'Solo Artist,Session (2),777218,LP,Jazz,"[""modal""]"\n',
    META: {}, EXTRA: {}, COVERS: { '777212': HASH }, PORTRAITS: {}
  };
  await mockCloud(page, { payload });
  await page.goto('/hosted.html#view=jazz&style=modal');
  await expect(page.locator('.jazz-card')).toHaveCount(5);
  const miles = page.locator('.jazz-card').filter({ hasText: 'Miles Davis' });
  await expect(miles).toHaveCount(1);
  await expect(miles.locator('img')).toHaveCount(1);
  await expect(page.locator('.jazz-card').filter({ hasText: 'Other Artist' })).toHaveCount(1);
  await expect(page.locator('.jazz-card').filter({ hasText: 'CD Exclusive' })).toHaveCount(1);
  await expect(page.locator('.jazz-hero-foot')).toContainText('5 albums in your collection');
  await expect(page.locator('[data-jazz-select="unclassified"] .jazz-choice-count')).toHaveText('0');
  await page.locator('.jazz-context > summary').click();
  await expect(page.locator('.jazz-key-match').filter({ hasText: 'Miles Davis' })).toHaveCount(1);
  await miles.click();
  await expect(page.locator('#dlg')).toBeVisible();
  await expect(page.locator('#dlg')).toContainText('Kind of Blue');
  await page.keyboard.press('Escape');
  await page.locator('.jazz-choice[data-jazz-select="hard-bop"]').click();
  await expect(page.locator('.jazz-card')).toHaveCount(1);
  await expect(page.locator('.jazz-card')).toContainText('Miles Davis');
  await page.locator('#vgrid').click();
  await expect(page.locator('#out .tile')).toHaveCount(5);
  await page.locator('#vcd').click();
  await expect(page.locator('#out .cd-item')).toHaveCount(3);
});

test('CD cards use the record layout and keep long names and mixed releases usable', async ({ page }) => {
  const artist = 'Ella Fitzgerald and Louis Armstrong with an exceptionally long ensemble name';
  const payload = {
    CSV: 'Artist,Title,release_id,Format,Released,Collection Personal Score,Collection # of Auditions\n' +
      `${artist},Record edition,777221,LP,2024,S-Tier,5\n` +
      `${artist},CD edition with a long album title that should fit the card,777222,CD,2025,S-Tier,5\n` +
      'Mixed Artist,Mixed edition,777223,LP + CD,2023,B-Tier,2\n',
    META: {}, EXTRA: {}, COVERS: { '777222': HASH }, PORTRAITS: {}
  };
  await mockCloud(page, { payload });
  await page.goto('/hosted.html');
  for (const width of [390, 1100]) {
    await page.setViewportSize({ width, height: 900 });
    await page.locator('#vgrid').click();
    const record = page.locator('#out .tile').filter({ hasText: 'Record edition' });
    const layout = await record.locator('.artist').evaluate(node => {
      const style = getComputedStyle(node);
      return { fontSize: style.fontSize, overflow: style.textOverflow, whiteSpace: style.whiteSpace };
    });
    const recordWidth = await record.evaluate(node => node.getBoundingClientRect().width);
    await page.locator('#vcd').click();
    const cd = page.locator('#out .cd-item').filter({ hasText: 'CD edition' });
    await expect(cd).toHaveAttribute('aria-label', `${artist} — CD edition with a long album title that should fit the card. Open CD details.`);
    await expect(cd.locator('img.cover')).toBeVisible();
    await expect(cd.locator('.dots, .tier')).toHaveCount(0);
    expect(await cd.locator('.artist').evaluate(node => {
      const style = getComputedStyle(node);
      return { fontSize: style.fontSize, overflow: style.textOverflow, whiteSpace: style.whiteSpace };
    })).toEqual(layout);
    expect(layout).toMatchObject({ overflow: 'ellipsis', whiteSpace: 'nowrap' });
    expect(await cd.evaluate(node => node.getBoundingClientRect().width)).toBeCloseTo(recordWidth, 1);
    expect(await cd.locator('.artist').evaluate(node => node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight))).toBeLessThanOrEqual(1.1);
    const mixed = page.locator('#out .cd-item').filter({ hasText: 'Mixed edition' });
    await expect(mixed).toContainText('CD · also in Records');
    await expect(mixed.locator('img')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await cd.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'CD details' })).toBeVisible();
    await page.keyboard.press('Escape');
  }
});

test('missing-information collections update, compose with filters and include CDs', async ({ page }) => {
  const payload = {
    CSV: 'Artist,Title,release_id,Format,CollectionFolder,Recording Year Start,Recording Year End,Recording Date Status\n' +
      'Complete Artist,Complete album,777301,LP,Jazz,2000,2000,user\n' +
      'Track Artist,No credits or year,777302,LP,Jazz,,,\n' +
      'Credit Artist,No cover or tracks,777303,LP,Rock,2001,2001,user\n' +
      'CD Artist,Incomplete CD,777304,CD,Jazz,,,\n',
    META: {}, EXTRA: { credits: {
      '777301': { comp: 'Composer', pers: [], trk: ['Track'] },
      '777302': { comp: '', pers: [], trk: ['Track'] },
      '777303': { comp: 'Composer', pers: [], trk: [] }
    } },
    COVERS: { '777301': HASH, '777302': HASH }, PORTRAITS: {}
  };
  await seedOwner(page);
  await mockCloud(page, { owner: true, payload });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await expect(page.locator('.collection-status')).toBeHidden();
  const missing = page.getByRole('combobox', { name: 'Missing information' });
  for (const [value, title] of [
    ['cover', 'No cover or tracks'],
    ['tracks', 'No cover or tracks'],
    ['credits', 'No credits or year'],
    ['recording', 'No credits or year']
  ]) {
    await openBrowseControls(page);
    await missing.selectOption(value);
    await expect(page.locator('#out .tile')).toHaveCount(1);
    await expect(page.locator('#out .tile')).toContainText(title);
  }
  await expect(page.locator('[data-clear-filter="missing"]')).toHaveText('Missing recording year ✕');
  await expect(page).toHaveURL(/missing=recording/);
  await page.reload();
  await openBrowseControls(page);
  await expect(missing).toHaveValue('recording');
  await page.locator('#out .tile').click();
  await page.locator('#dlg .recording-fold summary').click();
  await page.locator('#recording-year').fill('1999');
  await page.getByRole('button', { name: 'Save recording year' }).click();
  await page.locator('#dlg .x').click();
  await expect(page.locator('#out .tile')).toHaveCount(0);
  await page.locator('[data-clear-filter="missing"]').click();
  await expect(page.locator('#out .tile')).toHaveCount(3);

  await openBrowseControls(page);
  await missing.selectOption('cover');
  const placeholder = page.locator('#out .tile .cover-placeholder');
  await expect(placeholder).toHaveAttribute('aria-hidden', 'true');
  await expect(placeholder.locator('.cover-placeholder-disc')).toBeVisible();
  await expect(placeholder.locator('.cover-placeholder-label')).toHaveText('No cover');
  expect(await placeholder.evaluate(node =>
    node.querySelector('.cover-placeholder-disc').getBoundingClientRect().width / node.getBoundingClientRect().width
  )).toBeGreaterThan(0.3);
  await page.locator('#chips button[data-folder="Jazz"]').click();
  await expect(page.locator('#out .tile')).toHaveCount(0);
  await page.locator('#vcd').click();
  await expect(page.locator('#out .cd-item')).toHaveCount(1);
  await expect(page.locator('#out .cd-item')).toContainText('Incomplete CD');
  await openBrowseControls(page);
  await page.locator('#reset-filters-btn').click();
  await expect(missing).toHaveValue('any');
  await expect(page.locator('[data-clear-filter="missing"]')).toHaveCount(0);
});

test('collection status appears for saves and errors, then hides after success', async ({ page }) => {
  let releaseSave;
  const gate = new Promise(resolve => { releaseSave = resolve; });
  let attempts = 0;
  await seedOwner(page);
  await mockCloud(page, { owner: true });
  await page.route(CLOUD_ORIGIN + '/rest/v1/rpc/save_collection{,_delta}', async route => {
    attempts++;
    if (attempts === 1) {
      await gate;
      await route.fulfill({ status: 400, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify({ message: 'Test save failure' }) });
    } else {
      await route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify({ version: 2 }) });
    }
  });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  const status = page.locator('#collection-status');
  await expect(status).toBeHidden();
  await page.locator('#out .tile').click();
  await page.locator('#dlg .recording-fold summary').click();
  await page.locator('#recording-year').fill('1999');
  await page.getByRole('button', { name: 'Save recording year' }).click();
  await page.locator('#dlg .x').click();
  await expect(status).toBeVisible();
  await expect(page.locator('#cloud-status')).toContainText('Saving collection');
  releaseSave();
  await expect(page.locator('#cloud-status')).toContainText('Not saved to cloud');
  await page.waitForTimeout(4200);
  await expect(status).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud');
  await expect(status).toBeVisible();
  await expect(status).toBeHidden({ timeout: 6000 });
});

test('recovered changes retry automatically only when the cloud version matches', async ({ page }) => {
  const saved = [];
  await seedOwner(page);
  await mockCloud(page, { owner: true, onSave: value => saved.push(value) });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  const pending = collectionPayload();
  pending.CSV = pending.CSV.replace('Cloud listening note', 'Recovered note');
  pending.COVERS['999123'] = 'cloud-asset:' + HASH;
  pending.PORTRAITS['cloud test artist'] = 'cloud-asset:' + PORTRAIT_HASH;
  async function storePending(version) {
    await page.evaluate(({ version, data }) => new Promise((resolve, reject) => {
      const request = indexedDB.open('records-collection');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const tx = request.result.transaction('images', 'readwrite');
        tx.objectStore('images').put({ version, data }, 'collection-cloud-pending-v1');
        tx.oncomplete = () => { request.result.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
    }), { version, data: pending });
  }
  await storePending(1);
  await page.reload();
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud');
  expect(saved).toHaveLength(1);
  expect(saved[0].CSV).toContain('Recovered note');

  await storePending(1);
  await page.reload();
  await expect(page.locator('#cloud-status')).toContainText('conflict with the cloud');
  await page.waitForTimeout(1200);
  expect(saved).toHaveLength(1);
});

test('a database timeout is retried without losing an edit', async ({ page }) => {
  let attempts = 0, saved;
  await seedOwner(page);
  await mockCloud(page, { owner: true });
  await page.route(CLOUD_ORIGIN + '/rest/v1/rpc/save_collection{,_delta}', async route => {
    attempts++;
    if (attempts === 1) {
      await route.fulfill({ status: 500, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
        body: JSON.stringify({ code: '57014', message: 'canceling statement due to statement timeout' }) });
    } else {
      const request = route.request().postDataJSON();
      saved = request.new_payload || request.new_fields;
      await route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify({ version: 2 }) });
    }
  });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await page.locator('#out .tile').click();
  await page.locator('#dlg .recording-fold summary').click();
  await page.locator('#recording-year').fill('1999');
  await page.getByRole('button', { name: 'Save recording year' }).click();
  await expect(page.locator('#cloud-status')).toContainText('Retrying automatically');
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud');
  expect(attempts).toBe(2);
  expect(saved.CSV).toContain('1999');
});

test('ordinary edits send small deltas and retain large unchanged metadata across saves', async ({ page }) => {
  const payload = collectionPayload();
  payload.EXTRA = structuredClone(EXTRA);
  payload.EXTRA.summaries['999998'] = { text: 'x'.repeat(4_000_000), src: 'test' };
  const requests = [], saved = [];
  await seedOwner(page);
  await mockCloud(page, { owner: true, payload, onSave: value => saved.push(value),
    onCollectionRequest: (path, body) => requests.push({ path, bytes: Buffer.byteLength(body) }) });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await page.locator('#out .tile').click();
  await page.locator('#dlg .recording-fold summary').click();
  for (const year of ['1999', '2000']) {
    await page.locator('#recording-year').fill(year);
    await page.getByRole('button', { name: 'Save recording year' }).click();
    await expect.poll(() => saved.length).toBe(year === '1999' ? 1 : 2);
    await expect(page.locator('#cloud-status')).toContainText('Saved to cloud');
  }
  expect(requests.map(request => request.path)).toEqual([
    '/rest/v1/rpc/save_collection_delta', '/rest/v1/rpc/save_collection_delta'
  ]);
  expect(requests.every(request => request.bytes < 20_000)).toBe(true);
  expect(saved[1].EXTRA.summaries['999998'].text.length).toBe(4_000_000);
  expect(saved[1].CSV).toContain('2000');
});

test('refreshes Discogs covers only after confirmation and preserves failed covers', async ({ page }) => {
  const payload = collectionPayload();
  payload.CSV = 'Artist,Title,release_id,Format,CollectionFolder,App Manual ID\n' +
    'Cloud Test Artist,First Album,999123,LP,Jazz,\n' +
    'Cloud Test Artist,Second Album,999124,LP,Jazz,\n' +
    `Cloud Test Artist,Manual Album,,CD,Jazz,manual-${'d'.repeat(32)}\n`;
  payload.COVERS = { '999123': HASH, '999124': PORTRAIT_HASH, [`manual-${'d'.repeat(32)}`]: HASH };
  let saved;
  const requests = [];
  await mockCloud(page, { owner: true, payload, allowAssetRehash: true, onSave: value => { saved = value; } });
  await page.route('**/.netlify/functions/discogs?**', async route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has('img')) {
      requests.push(params.get('img'));
      await route.fulfill({ contentType: 'image/png', body: Buffer.from(IMAGE.split(',')[1], 'base64') });
    } else if (params.has('id')) {
      requests.push(params.get('id'));
      const body = params.get('id') === '999123'
        ? { id: 999123, images: [{ type: 'secondary', uri: 'https://i.discogs.com/back.png' }, { type: 'primary', uri: 'https://i.discogs.com/front.png' }] }
        : { id: 999124, images: [] };
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
    } else await route.fulfill({ contentType: 'application/json', body: '{"discogsToken":true}' });
  });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await page.locator('#collection-tools > summary').click();
  await page.locator('#covers-btn').click();
  await expect(page.locator('#covers-start')).toBeDisabled();
  await page.locator('#covers-replace').check();
  await expect(page.locator('#covers-count')).toContainText('2 releases to refresh');
  page.once('dialog', dialog => dialog.dismiss());
  await page.locator('#covers-start').click();
  expect(requests).toEqual([]);
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#covers-start').click();
  await expect(page.locator('#covers-status')).toContainText('1 updated, 1 failed', { timeout: 15000 });
  await expect(page.locator('#covers-log')).toContainText('Discogs has no image');
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud.', { timeout: 15000 });
  expect(requests).toEqual(['999123', 'https://i.discogs.com/front.png', '999124']);
  expect(saved.COVERS['999123']).not.toBe(HASH);
  expect(saved.COVERS['999124']).toBe(PORTRAIT_HASH);
  expect(saved.COVERS[`manual-${'d'.repeat(32)}`]).toBe(HASH);
  await page.reload();
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await page.locator('#collection-tools > summary').click();
  await page.locator('#covers-btn').click();
  await expect(page.locator('#covers-replace')).not.toBeChecked();
});

test('stopping a cover refresh does not apply an in-flight lookup', async ({ page }) => {
  let releaseRequest, resumeRelease, saved;
  const started = new Promise(resolve => { releaseRequest = resolve; });
  const gate = new Promise(resolve => { resumeRelease = resolve; });
  await mockCloud(page, { owner: true, onSave: value => { saved = value; } });
  await page.route('**/.netlify/functions/discogs?**', async route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has('id')) {
      releaseRequest(); await gate;
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ id: 999123, cover_image: 'https://i.discogs.com/front.png' }) });
    } else await route.fulfill({ contentType: 'application/json', body: '{"discogsToken":true}' });
  });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await page.locator('#collection-tools > summary').click();
  await page.locator('#covers-btn').click();
  await page.locator('#covers-replace').check();
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#covers-start').click();
  await started;
  await page.locator('#covers-stop').click();
  await expect(page.locator('#covers-close')).toBeDisabled();
  resumeRelease();
  await expect(page.locator('#covers-status')).toContainText('Stopped. 0 updated, 0 failed');
  await expect(page.locator('#covers-close')).toBeEnabled();
  expect(saved).toBeUndefined();
});

for (const finalSaveSucceeds of [true, false]) {
  test(`cover refresh handles a timeout when its final save ${finalSaveSucceeds ? 'recovers' : 'still fails'}`, async ({ page }) => {
    test.setTimeout(60000);
    await page.addInitScript(() => {
      const original = window.setTimeout;
      window.setTimeout = (callback, delay, ...args) =>
        original(callback, delay === 2000 || delay === 5000 ? 10 : delay, ...args);
    });
    const payload = collectionPayload();
    const ids = Array.from({ length: 11 }, (_, i) => 999123 + i);
    payload.CSV = 'Artist,Title,release_id,Format,CollectionFolder\n' +
      ids.map(id => `Artist,Album ${id},${id},LP,Jazz\n`).join('');
    payload.COVERS = Object.fromEntries(ids.map(id => [id, HASH]));
    let attempts = 0, allowSave = false, releaseLast, lastStarted, saved;
    const lastRequest = new Promise(resolve => { lastStarted = resolve; });
    const gate = new Promise(resolve => { releaseLast = resolve; });
    await mockCloud(page, { owner: true, payload, allowAssetRehash: true, onSave: value => { saved = value; } });
    await page.route(CLOUD_ORIGIN + '/rest/v1/rpc/save_collection*', async route => {
      attempts++;
      if (allowSave) return route.fallback();
      await route.fulfill({
        status: 500, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
        body: JSON.stringify({ code: '57014', message: 'canceling statement due to statement timeout' })
      });
    });
    await page.route('**/.netlify/functions/discogs?**', async route => {
      const params = new URL(route.request().url()).searchParams;
      if (params.has('img')) {
        await route.fulfill({ contentType: 'image/png', body: Buffer.from(IMAGE.split(',')[1], 'base64') });
      } else if (params.has('id')) {
        const id = Number(params.get('id'));
        if (id === ids.at(-1)) { lastStarted(); await gate; }
        await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ id, cover_image: 'https://i.discogs.com/front.png' }) });
      } else await route.fulfill({ contentType: 'application/json', body: '{"discogsToken":true}' });
    });
    await page.goto('/hosted.html');
    await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
    await page.locator('#collection-tools > summary').click();
    await page.locator('#covers-btn').click();
    await page.locator('#covers-replace').check();
    page.once('dialog', dialog => dialog.accept());
    await page.locator('#covers-start').click();
    await lastRequest;
    await expect.poll(() => attempts, { timeout: 10000 }).toBe(3);
    await expect(page.locator('#cloud-status')).toContainText('Cloud save delayed');
    await expect(page.locator('#notice')).toBeHidden();
    allowSave = finalSaveSucceeds;
    releaseLast();
    if (finalSaveSucceeds) {
      await expect(page.locator('#covers-status')).toContainText('11 updated, 0 failed. Saved to cloud.', { timeout: 15000 });
      await expect(page.locator('#notice')).toBeHidden();
      expect(saved.COVERS[String(ids.at(-1))]).not.toBe(HASH);
    } else {
      await expect(page.locator('#covers-status')).toContainText('Changes are not yet confirmed in the cloud', { timeout: 15000 });
      await expect(page.locator('#notice-message')).toContainText('Cloud save failed');
      await expect(page.locator('#cloud-status')).toContainText('Not saved to cloud');
      expect(attempts).toBe(6);
      expect(saved).toBeUndefined();
    }
  });
}

test('chooses a Discogs image for a shared release and saves it to the cloud', async ({ page }) => {
  const payload = collectionPayload();
  payload.CSV = 'Artist,Title,release_id,Format,CollectionFolder\nCloud Test Artist,Cloud Test Album,999123,LP + CD,Jazz\n';
  let saved, failImageFetch = false;
  await seedOwner(page);
  await mockCloud(page, { owner: true, payload, allowAssetRehash: true, onSave: value => { saved = value; Object.assign(payload, value); } });
  await page.route('**/.netlify/functions/discogs?**', async route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has('img')) {
      if (failImageFetch) await route.fulfill({ status: 503, body: 'Image unavailable' });
      else await route.fulfill({ contentType: 'image/png', body: Buffer.from(IMAGE.split(',')[1], 'base64') });
    } else {
      const body = params.has('id') ? {
        id: 999123, cover_image: 'https://i.discogs.com/front.png',
        images: [
          { uri: 'https://i.discogs.com/front.png', type: 'primary' },
          { uri: 'https://i.discogs.com/back.png', type: 'secondary' },
          { uri: 'https://unrelated.example/image.png', type: 'secondary' }
        ]
      } : { discogsToken: true, ai: false };
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
    }
  });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await page.locator('#out .tile').click();
  await page.getByRole('button', { name: 'Choose cover artwork' }).click();
  const picker = page.getByRole('dialog', { name: 'Choose cover artwork' });
  await expect(picker.locator('.cover-choice')).toHaveCount(3);
  await expect(picker.getByRole('button', { name: 'Discogs image 2' })).toBeVisible();
  await expect.poll(() => picker.getByRole('button', { name: 'Discogs image 2' }).locator('img').evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
  await picker.getByRole('button', { name: 'Discogs image 2' }).click();
  await expect(picker.getByRole('button', { name: 'Discogs image 2' })).toHaveAttribute('aria-pressed', 'true');
  failImageFetch = true;
  await picker.getByRole('button', { name: 'Save cover' }).click();
  await expect(picker.locator('#cover-picker-status')).toContainText('Image proxy HTTP 503');
  expect(saved).toBeUndefined();
  failImageFetch = false;
  await picker.getByRole('button', { name: 'Save cover' }).click();
  await expect(picker).toBeHidden();
  await expect.poll(() => saved && saved.COVERS['999123']).not.toBe(HASH);
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud.');
  await page.reload();
  await page.locator('#vcd').click();
  await page.locator('#out .cd-item').scrollIntoViewIfNeeded();
  await expect(page.locator('#out .cd-item img')).toHaveAttribute('src', /^data:image\/jpeg;base64,/);
});

test('offline uploaded cover survives reload and restoring an older HTML backup', async ({ page }, testInfo) => {
  test.setTimeout(60000);
  const localFile = pathToFileURL(join(__dirname, '..', '..', 'index.html')).href;
  await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
  await page.goto(localFile);
  await expect(page.locator('#collection-status')).toBeHidden();
  await openBrowseControls(page);
  await page.locator('#discovery-btn').click();
  await page.locator('#discovery-add-clue').click();
  await page.locator('#discovery-add-clue').click();
  await page.locator('#discovery-source').selectOption('favourites');
  await page.locator('#discovery-close').click();
  const first = page.locator('#out .tile').first();
  const label = await first.getAttribute('aria-label');
  const original = await first.locator('img.cover').getAttribute('src');
  await page.locator('#collection-tools > summary').click();
  const downloaded = page.waitForEvent('download');
  await page.locator('#save-html-to-btn').click();
  const backupPath = testInfo.outputPath('before-cover-change.html');
  await (await downloaded).saveAs(backupPath);

  await first.click();
  await page.getByRole('button', { name: 'Choose cover artwork' }).click();
  const picker = page.getByRole('dialog', { name: 'Choose cover artwork' });
  await expect(picker.locator('#cover-picker-status')).toContainText('unavailable offline');
  await picker.locator('#cover-upload').setInputFiles({
    name: 'not-an-image.txt', mimeType: 'text/plain', buffer: Buffer.from('not an image')
  });
  await expect(picker.locator('#cover-picker-status')).toContainText('Choose a JPEG');
  await expect(picker.getByRole('button', { name: 'Save cover' })).toBeDisabled();
  await picker.locator('#cover-upload').setInputFiles({
    name: 'cover.png', mimeType: 'image/png', buffer: Buffer.from(IMAGE.split(',')[1], 'base64')
  });
  await expect(picker.getByRole('button', { name: 'Uploaded image' })).toHaveAttribute('aria-pressed', 'true');
  await picker.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('#dlg img.cover-lg')).toHaveAttribute('src', original);

  await page.getByRole('button', { name: 'Choose cover artwork' }).click();
  await picker.locator('#cover-upload').setInputFiles({
    name: 'cover.png', mimeType: 'image/png', buffer: Buffer.from(IMAGE.split(',')[1], 'base64')
  });
  await picker.getByRole('button', { name: 'Save cover' }).click();
  await expect(picker).toBeHidden();
  await expect(page.locator('#collection-status')).toContainText('Cover saved on this device');
  await expect(page.locator('#collection-status')).toBeVisible();
  await expect(page.locator('#collection-status')).toBeHidden({ timeout: 6000 });
  const chosen = await page.locator('#dlg img.cover-lg').getAttribute('src');
  expect(chosen).toMatch(/^data:image\/jpeg;base64,/);
  expect(chosen).not.toBe(original);
  await page.locator('#dlg .x').click();
  await page.reload();
  await expect(page.locator('#out .tile').first()).toHaveAttribute('aria-label', label);
  await expect(page.locator('#out .tile').first().locator('img.cover')).toHaveAttribute('src', chosen);

  await openBrowseControls(page);
  await page.locator('#discovery-btn').click();
  await page.locator('#discovery-source').selectOption('favourites');
  await page.locator('#discovery-close').click();
  await page.locator('#collection-tools > summary').click();
  const updatedDownload = page.waitForEvent('download');
  await page.locator('#save-html-to-btn').click();
  const updatedBackup = testInfo.outputPath('with-chosen-cover.html');
  await (await updatedDownload).saveAs(updatedBackup);
  const freshContext = await page.context().browser().newContext();
  try {
    const freshPage = await freshContext.newPage();
    await freshPage.goto(pathToFileURL(updatedBackup).href);
    await expect(freshPage.locator('#out .tile').first().locator('img.cover')).toHaveAttribute('src', chosen);
    await openBrowseControls(freshPage);
    await freshPage.locator('#discovery-btn').click();
    await expect(freshPage.locator('#discovery-source')).toHaveValue('clues');
    await expect(freshPage.locator('#discovery-key-1')).toBeVisible();
    await expect(freshPage.locator('#discovery-key-1')).toHaveAttribute('required', '');
    await expect(freshPage.locator('#discovery-key-2')).toBeHidden();
    await expect(freshPage.locator('#discovery-add-clue')).toBeVisible();
  } finally { await freshContext.close(); }

  page.once('dialog', dialog => dialog.accept());
  await page.locator('#import-html-file').setInputFiles(backupPath);
  await expect(page.locator('#out .tile').first().locator('img.cover')).toHaveAttribute('src', original);
});

test('Jazz explorer mobile search, filters, related navigation and empty styles', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockCloud(page);
  await page.goto('/hosted.html#view=jazz');
  await expect(page.locator('.jazz-choice')).toHaveCount(19);
  await expect(page.locator('.jazz-detail')).toBeHidden();
  await page.locator('#jazz-search').fill('space, repetition');
  await expect(page.locator('.jazz-choice')).toHaveCount(1);
  await page.locator('.jazz-choice').click();
  await expect(page.locator('#jazz-style-name')).toHaveText('Modal jazz');
  await expect(page.locator('.jazz-browse')).toBeHidden();
  await expect(page.locator('.jazz-card .record-title')).toHaveText(['Cloud Test Album']);
  await page.locator('.jazz-related-links [data-jazz-select="post-bop"]').click();
  await expect(page.locator('#jazz-style-name')).toHaveText('Post-bop');
  await expect(page.locator('.jazz-detail')).toContainText('No albums in your collection for this style yet');
  await page.goBack();
  await expect(page.locator('#jazz-style-name')).toHaveText('Modal jazz');
  await page.locator('.jazz-back').click();
  await expect(page.locator('#jazz-search')).toHaveValue('space, repetition');
  await page.locator('#jazz-search').fill('no-such-style');
  await expect(page.locator('.jazz-search-empty')).toBeVisible();
  await page.getByRole('button', { name: 'Clear search & filters', exact: true }).click();
  await page.getByRole('button', { name: 'In my collection', exact: true }).click();
  await expect(page.locator('.jazz-choice')).toHaveCount(1);
  await page.getByRole('button', { name: 'All styles', exact: true }).click();
  await page.locator('.jazz-choice[data-jazz-select="modal"]').click();
  for (const width of [320, 390, 600, 1000]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.jazz-back').click();
  await expect(page.locator('.jazz-choice')).toHaveCount(19);
  for (const width of [320, 390, 600]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

test('Artists and Labels stay accessible without redundant collection tools', async ({ page }) => {
  await mockCloud(page);
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile')).toHaveCount(1);
  await page.locator('#collection-tools > summary').click();
  await expect(page.locator('#collection-tools').getByRole('button', { name: /browse (artists|labels)/i })).toHaveCount(0);
  await page.keyboard.press('a');
  await expect(page.locator('#artists-dlg')).toBeVisible();
  await page.locator('#artists-close').click();
  await page.keyboard.press('b');
  await expect(page.locator('#labels-dlg')).toBeVisible();
  await page.locator('#labels-close').click();
  await page.locator('#vartists').click();
  await expect(page.locator('#artists-view')).toBeVisible();
  await page.locator('#vlabels').click();
  await expect(page.locator('#labels-view')).toBeVisible();
});

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test('collection guidance is in Help & shortcuts at ' + viewport.width + 'px', async ({ page }) => {
    await page.setViewportSize(viewport);
    await mockCloud(page);
    await page.goto('/hosted.html');
    await expect(page.locator('#out .tile')).toHaveCount(1);
    if (!(await page.locator('#collection-tools > summary').isVisible())) await page.locator('#mobile-more > summary').click();
    await page.locator('#collection-tools > summary').click();
    await expect(page.locator('#collection-tools .tools-panel p')).toHaveCount(0);
    await page.locator('#help-btn').click();
    const help = page.getByRole('dialog', { name: 'Help and shortcuts' });
    await expect(help).toBeVisible();
    await expect(help).toContainText('Only the signed-in owner can publish changes');
    await expect(help).toContainText('Import HTML backup restores a saved collection');
    await expect(help).toContainText('Save release information checks records and CDs');
    await help.getByText('Save release information checks records and CDs', { exact: false }).scrollIntoViewIfNeeded();
    await expect(help.getByText('Save release information checks records and CDs', { exact: false })).toBeInViewport();
    await page.locator('#shortcuts-close').click();
    await page.keyboard.press('?');
    await expect(help).toBeVisible();
  });
}

test('Sleeves has a matching collection heading and add button, including with no matches', async ({ page }) => {
  await seedOwner(page);
  await mockCloud(page, { owner: true });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  const section = page.locator('#out .record-collection');
  const heading = section.getByRole('heading', { name: 'Record collection' });
  const add = section.getByRole('button', { name: '+ Add record' });
  await expect(heading).toBeVisible();
  await expect(section.locator('.grid .tile')).toHaveCount(1);
  const headingBox = await heading.boundingBox(), addBox = await add.boundingBox();
  expect(addBox.x).toBeGreaterThan(headingBox.x);
  expect(Math.abs((headingBox.y + headingBox.height / 2) - (addBox.y + addBox.height / 2))).toBeLessThan(2);
  await page.locator('#q').fill('no-matching-record-98127');
  await expect(section.locator('.empty')).toBeVisible();
  await expect(add).toBeVisible();
  await add.click();
  await expect(page.getByRole('dialog', { name: 'Add a record' })).toBeVisible();
  await page.locator('#add-close').click();
  await page.locator('#vtable').click();
  await expect(page.locator('#out .record-collection')).toHaveCount(0);
  await page.locator('#vgrid').click();
  await page.setViewportSize({ width: 320, height: 800 });
  await expect(heading).toBeVisible();
  await expect(add).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  const mobileHeading = await heading.boundingBox(), mobileAdd = await add.boundingBox();
  expect(mobileAdd.x).toBeGreaterThan(mobileHeading.x);
  expect(Math.abs((mobileHeading.y + mobileHeading.height / 2) - (mobileAdd.y + mobileAdd.height / 2))).toBeLessThan(2);
});

test('adding records and CDs remains available from their views and the record shortcut', async ({ page }) => {
  await seedOwner(page);
  await mockCloud(page, { owner: true });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await page.locator('#collection-tools > summary').click();
  await expect(page.locator('#collection-tools').getByRole('button', { name: /^\+ Add (record|CD)$/i })).toHaveCount(0);
  await page.locator('#collection-tools > summary').click();
  await openAddDialog(page, 'record');
  await expect(page.getByRole('dialog', { name: 'Add a record' })).toBeVisible();
  await page.locator('#add-close').click();
  await openAddDialog(page, 'cd');
  await expect(page.getByRole('dialog', { name: 'Add a CD' })).toBeVisible();
  await page.locator('#add-close').click();
  await page.keyboard.press('n');
  await expect(page.getByRole('dialog', { name: 'Add a record' })).toBeVisible();
});

test('release information fills gaps, preserves existing data and only rechecks missing sources on request', async ({ page }, testInfo) => {
  const payload = {
    CSV: 'Catalog#,Artist,Title,Format,release_id,CollectionFolder,Country,Barcode,Collection Revision Notes\n' +
      'Original,Cloud Test Artist,Existing Album,LP,999123,Jazz,Japan,original barcode,Keep this note\n' +
      ',Second Artist,Missing Album,CD,999124,Jazz,,,\n' +
      ',No ID Artist,No ID Album,LP,,Jazz,,,\n',
    META: { bakedAt: '2026-01-01T00:00:00.000Z' }, EXTRA: structuredClone(EXTRA),
    COVERS: { '999123': HASH }, PORTRAITS: { 'cloud test artist': PORTRAIT_HASH }
  };
  const requests = [];
  let saved, improved = false;
  await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
  await seedOwner(page);
  await mockCloud(page, { owner: true, payload, allowAssetRehash: true, onSave: value => { saved = value; Object.assign(payload, value); } });
  await mockCdDiscogs(page, { release: async id => {
    requests.push(id);
    if (id === '999123') return {
      ...cdRelease(Number(id)),
      extraartists: [{ name: 'Discogs Composer', role: 'Composed By' }],
      tracklist: [{ position: 'A1', title: 'Barcode Test Track', duration: '4:12', extraartists: [{ name: 'Track Composer', role: 'Composed By' }] }]
    };
    if (!improved) return { id: Number(id), tracklist: [], extraartists: [], identifiers: [], labels: [] };
    return { ...cdRelease(Number(id)), extraartists: [{ name: 'New Composer', role: 'Composed By' }] };
  } });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await openReleaseInformation(page);
  await expect(page.locator('#details-count')).toContainText('1 release without an ID skipped');
  await page.locator('#details-start').click();
  await expect(page.locator('#details-status')).toContainText('Finished.');
  await expect(page.locator('#details-log')).toContainText('Discogs did not provide tracklist, credits, country, barcode, catalogue number, cover');
  await expect.poll(() => saved && saved.EXTRA.releaseDetails && saved.EXTRA.releaseDetails['999124']).toBeTruthy();
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud.');
  expect(saved.CSV).toContain('Original,Cloud Test Artist,Existing Album');
  expect(saved.CSV).toContain('original barcode');
  expect(saved.CSV).toContain('Keep this note');
  expect(saved.COVERS['999123']).toBe(HASH);
  expect(saved.EXTRA.credits['999123'].trk).toEqual(['Cloud track']);
  expect(saved.EXTRA.releaseDetails['999123'].tracklist[0].title).toBe('Barcode Test Track');
  expect(saved.EXTRA.releaseDetails['999123'].tracklist[0].credits[0].name).toBe('Track Composer');
  expect(saved.EXTRA.releaseDetails['999123'].personnel[0].role).toBe('Composed By');
  expect(requests).toEqual(['999123', '999124']);
  await page.reload();
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await openReleaseInformation(page);
  await expect(page.locator('#details-status')).toHaveText('Nothing to check');
  improved = true;
  await page.locator('#details-retry').check();
  await page.locator('#details-start').click();
  await expect(page.locator('#details-status')).toContainText('Finished.');
  await expect.poll(() => saved && saved.EXTRA.releaseDetails['999124'].tracklist.length).toBe(1);
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud.');
  expect(saved.EXTRA.releaseDetails['999124'].credits.pers[0].n).toBe('New Composer');
  expect(saved.CSV).toContain('4006381333931');
  expect(saved.COVERS['999124']).toMatch(/^[a-f0-9]{64}$/);
  expect(requests).toEqual(['999123', '999124', '999124']);
  await page.reload();
  await page.locator('#vcd').click();
  await page.locator('#out .cd-item').filter({ hasText: 'Missing Album' }).click();
  await expect(page.getByRole('dialog', { name: 'CD details' })).toContainText('4006381333931');
  await page.keyboard.press('Escape');
  const tools = page.locator('#collection-tools > summary');
  if (!(await page.locator('#save-html-to-btn').isVisible())) await tools.click();
  const downloaded = page.waitForEvent('download');
  await page.locator('#save-html-to-btn').click();
  const backupPath = testInfo.outputPath('release-information-backup.html');
  await (await downloaded).saveAs(backupPath);
  const html = readFileSync(backupPath, 'utf8');
  const start = '/*<DATA:EXTRA>*/var EXTRA=';
  const extra = JSON.parse(html.slice(html.indexOf(start) + start.length, html.indexOf(';/*</DATA:EXTRA>*/')));
  expect(extra.releaseDetails['999124'].tracklist[0].title).toBe('Barcode Test Track');
  const accept = dialog => dialog.accept();
  page.on('dialog', accept);
  await Promise.all([page.waitForEvent('load'), page.locator('#import-html-file').setInputFiles(backupPath)]);
  page.off('dialog', accept);
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  expect(saved.EXTRA.releaseDetails['999124'].credits.pers[0].n).toBe('New Composer');
  await page.goto(pathToFileURL(backupPath).href);
  await page.locator('#vcd').click();
  await page.locator('#out .cd-item').filter({ hasText: 'Missing Album' }).click();
  await expect(page.getByRole('dialog', { name: 'CD details' })).toContainText('4006381333931');
});

test('release information retries ID mismatches and failed cover downloads without losing metadata', async ({ page }) => {
  const payload = {
    CSV: 'Artist,Title,Format,release_id,CollectionFolder\nFirst,First Album,LP,999123,Jazz\nSecond,Second Album,CD,999124,Jazz\n',
    META: { bakedAt: '2026-01-01T00:00:00.000Z' }, EXTRA: { credits: {}, summaries: {}, bios: {}, dgArtists: {} },
    COVERS: {}, PORTRAITS: {}
  };
  let saved, retry = false;
  await seedOwner(page);
  await mockCloud(page, { owner: true, payload, onSave: value => { saved = value; Object.assign(payload, value); } });
  await page.route('**/.netlify/functions/discogs?**', async route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has('img')) return route.fulfill({ status: 503, body: 'Image unavailable' });
    const id = Number(params.get('id'));
    const release = { ...cdRelease(id), extraartists: [{ name: 'Saved Composer', role: 'Composed By' }] };
    if (!retry && id === 999123) release.id = 42;
    if (!retry && id === 999124) release.images = [{ uri: 'https://i.discogs.com/broken.jpg' }];
    return route.fulfill({ json: params.has('status') ? { discogsToken: true } : release });
  });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await openReleaseInformation(page);
  await page.locator('#details-start').click();
  await expect(page.locator('#details-status')).toContainText('Finished.');
  await expect(page.locator('#details-log')).toContainText('different release ID');
  await expect(page.locator('#details-log')).toContainText('Image proxy HTTP 503');
  await expect.poll(() => saved && saved.EXTRA.releaseDetails && saved.EXTRA.releaseDetails['999124']).toBeTruthy();
  expect(saved.EXTRA.releaseDetails['999123']).toBeUndefined();
  expect(saved.EXTRA.releaseDetails['999124'].tracklist[0].title).toBe('Barcode Test Track');
  retry = true;
  await page.locator('#details-start').click();
  await expect(page.locator('#details-status')).toContainText('Finished.');
  await expect.poll(() => saved && saved.COVERS['999123'] && saved.COVERS['999124']).toBeTruthy();
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud.');
  expect(saved.EXTRA.releaseDetails['999124'].credits.pers[0].n).toBe('Saved Composer');
});

test('release information respects read-only access', async ({ page }) => {
  let requests = 0;
  await mockCloud(page, { owner: false });
  await mockCdDiscogs(page, { release: async id => { requests++; return cdRelease(Number(id)); } });
  await page.goto('/hosted.html');
  await expect(page.locator('#collection-login')).toBeVisible();
  await expect(page.locator('#details-btn')).toBeHidden();
  expect(requests).toBe(0);
});

test('release information stops after the current release and surfaces a cloud save failure', async ({ page }) => {
  const payload = {
    CSV: 'Artist,Title,Format,release_id,CollectionFolder\nFirst,First Album,LP,999123,Jazz\nSecond,Second Album,CD,999124,Jazz\n',
    META: { bakedAt: '2026-01-01T00:00:00.000Z' }, EXTRA: { credits: {}, summaries: {}, bios: {}, dgArtists: {} },
    COVERS: {}, PORTRAITS: {}
  };
  let releaseRequest, resumeRelease;
  const started = new Promise(resolve => { releaseRequest = resolve; });
  const gate = new Promise(resolve => { resumeRelease = resolve; });
  const requests = [];
  await seedOwner(page);
  await mockCloud(page, { owner: true, payload });
  let saveAttempts = 0;
  await page.route(CLOUD_ORIGIN + '/rest/v1/rpc/save_collection{,_delta}', route => {
    saveAttempts++;
    return route.fulfill(saveAttempts === 1
      ? { status: 503, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify({ message: 'Test save failure' }) }
      : { status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify({ version: 2 }) });
  });
  await mockCdDiscogs(page, { release: async id => {
    requests.push(id); releaseRequest(); await gate;
    return { id: Number(id), tracklist: [], extraartists: [], identifiers: [], labels: [] };
  } });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await openReleaseInformation(page);
  await page.locator('#details-start').click();
  await started;
  await page.locator('#details-stop').click();
  resumeRelease();
  await expect(page.locator('#details-status')).toContainText('Stopped.');
  await expect(page.locator('#cloud-status')).toContainText('Not saved to cloud.');
  expect(requests).toEqual(['999123']);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud.');
  expect(saveAttempts).toBe(2);
});

test('manual CD works offline, including artwork and separate copies', async ({ page }) => {
  const localFile = pathToFileURL(join(__dirname, '..', '..', 'index.html')).href;
  await page.goto(localFile);
  await openAddDialog(page);
  await page.locator('#add-manual-toggle').click();
  await page.locator('#add-manual-artist').fill('Offline Manual Artist');
  await page.locator('#add-manual-title').fill('Offline Manual Album');
  await page.locator('#add-price').fill('8');
  await page.locator('#add-lookup').click();
  await page.locator('#add-submit').click();
  await expect(page.locator('#dlg')).toBeVisible();
  await page.getByRole('button', { name: 'Choose cover artwork' }).click();
  await page.locator('#cover-upload').setInputFiles({
    name: 'cover.png', mimeType: 'image/png', buffer: Buffer.from(IMAGE.split(',')[1], 'base64')
  });
  await page.locator('#cover-picker-save').click();
  await expect(page.locator('#cover-picker')).toBeHidden();
  await page.reload();
  await page.locator('#vcd').click();
  const cds = page.locator('#out .cd-item').filter({ hasText: 'Offline Manual Album' });
  await expect(cds).toHaveCount(1);
  await cds.first().click();
  await expect(page.locator('#dlg img.cover-lg')).toHaveAttribute('src', /^data:image\/jpeg;base64,/);
  await page.locator('#dlg summary').filter({ hasText: 'Release details' }).click();
  await expect(page.locator('#purchase-price')).toHaveValue('8.00');
  await page.locator('#dlg .x').click();
  await openAddDialog(page);
  await page.locator('#add-manual-toggle').click();
  await page.locator('#add-manual-artist').fill('Offline Manual Artist');
  await page.locator('#add-manual-title').fill('Offline Manual Album');
  await page.locator('#add-lookup').click();
  await page.locator('#add-submit').click();
  await expect(page.locator('#dlg')).toBeVisible();
  await page.locator('#dlg .x').click();
  await expect(cds).toHaveCount(2);
  await page.reload();
  await expect(cds).toHaveCount(2);
});

test('manual CD keeps its private price and uploaded artwork across cloud and HTML backups', async ({ page }, testInfo) => {
  test.setTimeout(60000);
  let saved, prices;
  await seedOwner(page);
  await mockCloud(page, { owner: true, onSave: value => { saved = value; }, onPriceSave: value => { prices = value; } });
  await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await openAddDialog(page);
  await page.locator('#add-manual-toggle').click();
  await page.locator('#add-lookup').click();
  await expect(page.locator('#add-status')).toContainText('artist and album');
  await page.locator('#add-manual-artist').fill('Manual Artist');
  await page.locator('#add-manual-title').fill('Manual Album');
  await page.locator('#add-manual-format').selectOption('SACD');
  await page.locator('#add-manual-year').fill('bad');
  await page.locator('#add-lookup').click();
  await expect(page.locator('#add-status')).toContainText('four-digit');
  await page.locator('#add-manual-year').fill('2004');
  await page.locator('#add-manual-label').fill('Manual Label');
  await page.locator('#add-price').fill('12,50');
  await page.locator('#add-lookup').click();
  await expect(page.locator('#add-preview')).toContainText('SACD');
  await page.locator('#add-submit').click();
  await expect(page.locator('#dlg')).toBeVisible();
  await expect.poll(() => prices && Object.keys(prices).find(key => key.startsWith('manual-'))).toBeTruthy();
  const manualId = Object.keys(prices)[0];
  expect(prices[manualId]).toBe('12.50');
  await page.getByRole('button', { name: 'Choose cover artwork' }).click();
  await page.locator('#cover-upload').setInputFiles({
    name: 'cover.png', mimeType: 'image/png', buffer: Buffer.from(IMAGE.split(',')[1], 'base64')
  });
  await page.locator('#cover-picker-save').click();
  await expect.poll(() => saved && saved.COVERS[manualId]).toBeTruthy();
  expect(saved.CSV).toContain(manualId);
  expect(saved.CSV).not.toContain('12.50');
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud.');
  await page.reload();
  await page.locator('#vcd').click();
  await page.locator('#out .cd-item').filter({ hasText: 'Manual Album' }).click();
  await expect(page.locator('#dlg img.cover-lg')).toHaveAttribute('src', /^data:image\/jpeg;base64,/);
  await page.locator('#dlg summary').filter({ hasText: 'Release details' }).click();
  await expect(page.locator('#purchase-price')).toHaveValue('12.50');
  await page.locator('#dlg .x').click();
  await page.locator('#collection-tools > summary').click();
  const [backup] = await Promise.all([page.waitForEvent('download'), page.locator('#save-html-to-btn').click()]);
  const backupPath = testInfo.outputPath('manual-cd.html');
  await backup.saveAs(backupPath);
  const fresh = await page.context().browser().newContext();
  try {
    const localPage = await fresh.newPage();
    await localPage.goto(pathToFileURL(backupPath).href);
    await localPage.locator('#vcd').click();
    await localPage.locator('#out .cd-item').filter({ hasText: 'Manual Album' }).click();
    await expect(localPage.locator('#dlg img.cover-lg')).toHaveAttribute('src', /^data:image\/jpeg;base64,/);
    await localPage.locator('#dlg summary').filter({ hasText: 'Release details' }).click();
    await expect(localPage.locator('#purchase-price')).toHaveValue('12.50');
  } finally { await fresh.close(); }
});

test('CD barcode matches are selected, previewed, saved and reloaded as actual CDs', async ({ page }) => {
  const payload = collectionPayload();
  let saved, searched;
  await seedOwner(page);
  await mockCloud(page, { owner: true, payload, onSave: value => { saved = value; Object.assign(payload, value); } });
  await mockCdDiscogs(page, { onSearch: params => { searched = params.get('barcode'); } });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await openAddDialog(page);
  await page.locator('#add-barcode').fill('4006 3813-33931');
  await page.locator('#add-barcode-search').click();
  await expect(page.locator('.barcode-result')).toHaveCount(2);
  expect(searched).toBe('4006381333931');
  await expect(page.locator('#add-submit')).toBeDisabled();
  await expect(page.locator('.barcode-result').nth(1)).toContainText('US');
  await page.locator('.barcode-result').first().click();
  await expect(page.locator('#add-preview')).toContainText('2xCD, Album');
  await expect(page.locator('#add-preview')).toContainText('Barcode Test Label');
  await expect(page.locator('#add-preview')).toContainText('4006381333931');
  await page.locator('#add-submit').click();
  await expect(page.locator('#dlg')).toBeVisible();
  await expect.poll(() => saved && saved.CSV).toContain('Barcode Test Album');
  expect(saved.CSV).toContain('2xCD, Album');
  expect(saved.CSV).toContain('4006381333931');
  expect(saved.EXTRA.credits['888111'].trk).toContain('Barcode Test Track');
  expect(saved.EXTRA.releaseDetails['888111'].tracklist[0].title).toBe('Barcode Test Track');
  await page.reload();
  await expect(page.locator('#out .cd-item')).toHaveCount(1);
  await expect(page.locator('#out .cd-item')).toContainText('Barcode Test Album');
  await page.locator('#out .cd-item').click();
  await page.getByRole('textbox', { name: 'Comments', exact: true }).fill('Newly added CD comments');
  await expect.poll(() => saved.CSV).toContain('Newly added CD comments');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('fs-user-records-v4')).find(record => record.id === 888111).cdComments)).toBe('Newly added CD comments');
  await page.locator('#dlg .x').click();
  await page.locator('#vgrid').click();
  await expect(page.locator('#out .tile')).toHaveCount(1);
  await expect(page.locator('#out')).not.toContainText('Barcode Test Album');
  await expect(page.locator('#record-count')).toHaveText('1');
  await expect(page.locator('#cd-count')).toHaveText('1');
  await openAddDialog(page);
  await page.locator('#add-url').fill('888111');
  await page.locator('#add-lookup').click();
  await expect(page.locator('#add-status')).toContainText('already in the collection');
  await expect(page.locator('#add-submit')).toBeDisabled();
});

test('keep adding CDs resets the form after each save and retains the option', async ({ page }) => {
  const payload = collectionPayload();
  let saved, savedPrices;
  await seedOwner(page);
  await mockCloud(page, { owner: true, payload, onSave: value => { saved = value; Object.assign(payload, value); }, onPriceSave: value => { savedPrices = value; } });
  await mockCdDiscogs(page);
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await openAddDialog(page);
  await page.getByLabel('Keep adding CDs after saving').check();
  await page.locator('#add-barcode').fill('4006381333931');
  await page.locator('#add-barcode-search').click();
  await page.locator('.barcode-result').first().click();
  await expect(page.locator('#add-submit')).toBeEnabled();
  await page.locator('#add-folder').fill('My CDs');
  await page.locator('#add-price').fill('0');
  await page.evaluate(() => {
    window.originalStorageSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === 'fs-user-records-v4') throw new DOMException('Simulated full storage', 'QuotaExceededError');
      return window.originalStorageSetItem.call(this, key, value);
    };
  });
  await page.locator('#add-submit').click();
  await expect(page.locator('#add-status')).toContainText('could not be saved');
  expect(savedPrices).toBeUndefined();
  await expect(page.locator('#add-preview')).toBeVisible();
  await expect(page.locator('#add-keep')).toBeChecked();
  await page.evaluate(() => { Storage.prototype.setItem = window.originalStorageSetItem; });
  await page.locator('#notice-close').click();
  await page.locator('#add-submit').click();
  await expect(page.locator('#add-dlg')).toBeVisible();
  await expect(page.locator('#add-status')).toContainText('Ready for the next CD');
  await expect(page.locator('#add-barcode')).toBeFocused();
  await expect(page.locator('#add-barcode')).toHaveValue('');
  await expect(page.locator('#add-url')).toHaveValue('');
  await expect(page.locator('#add-folder')).toHaveValue('');
  await expect(page.locator('#add-price')).toHaveValue('');
  expect(savedPrices['888111']).toBe('0.00');
  await expect(page.locator('#add-preview')).toBeHidden();
  await expect(page.locator('.barcode-result')).toHaveCount(0);
  await expect(page.locator('#add-submit')).toBeDisabled();
  await expect(page.locator('#add-keep')).toBeChecked();
  await page.locator('#add-url').fill('888112');
  await page.locator('#add-lookup').click();
  await expect(page.locator('#add-submit')).toBeEnabled();
  await page.locator('#add-submit').click();
  await expect(page.locator('#add-status')).toContainText('Ready for the next CD');
  await expect(page.locator('#add-keep')).toBeChecked();
  await expect.poll(() => saved && saved.CSV).toContain('888112');
  expect(saved.CSV).toContain('888111');
  expect(saved.CSV).not.toContain('0.00');
  await page.reload();
  await expect(page.locator('#out .cd-item')).toHaveCount(2);
  await openAddDialog(page);
  await expect(page.locator('#add-keep')).not.toBeChecked();
  await page.locator('#add-cancel').click();
  await openAddDialog(page, 'record');
  await expect(page.locator('#add-keep-label')).toBeHidden();
});

test('adding a record validates and privately saves an optional purchase price', async ({ page }) => {
  const payload = collectionPayload();
  let saved, savedPrices;
  await seedOwner(page);
  await mockCloud(page, {
    owner: true, payload,
    onSave: value => { saved = value; Object.assign(payload, value); },
    onPriceSave: value => { savedPrices = value; }
  });
  await mockCdDiscogs(page, { release: id => cdRelease(Number(id), 'Vinyl') });
  await page.goto('/hosted.html');
  await openAddDialog(page, 'record');
  await page.locator('#add-url').fill('888111');
  await page.locator('#add-lookup').click();
  await expect(page.locator('#add-submit')).toBeEnabled();
  await page.locator('#add-price').fill('-1');
  await page.locator('#add-submit').click();
  await expect(page.locator('#add-status')).toContainText('Invalid purchase price');
  expect(saved).toBeUndefined();
  expect(savedPrices).toBeUndefined();
  await page.locator('#add-price').fill('12,34');
  await page.locator('#add-submit').click();
  await expect.poll(() => savedPrices && savedPrices['888111']).toBe('12.34');
  await expect.poll(() => saved && saved.CSV).toContain('888111');
  expect(saved.CSV).not.toContain('12.34');
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud.');
  await page.reload();
  await page.locator('#out .tile').filter({ hasText: 'Barcode Test Album' }).click();
  await page.locator('#dlg summary').filter({ hasText: 'Release details' }).click();
  await expect(page.locator('#purchase-price')).toHaveValue('12.34');
});

test('a failed price save keeps the added release and allows retry without a duplicate', async ({ page }) => {
  const payload = collectionPayload();
  let failPrice = true, saved, savedPrices;
  await seedOwner(page);
  await mockCloud(page, {
    owner: true, payload, priceSaveFailure: () => failPrice,
    onSave: value => { saved = value; Object.assign(payload, value); },
    onPriceSave: value => { savedPrices = value; }
  });
  await mockCdDiscogs(page);
  await page.goto('/hosted.html');
  await openAddDialog(page);
  await page.locator('#add-url').fill('888111');
  await page.locator('#add-lookup').click();
  await expect(page.locator('#add-submit')).toBeEnabled();
  await page.locator('#add-price').fill('12,34');
  await page.locator('#add-submit').click();
  await expect(page.locator('#add-status')).toContainText('release was added, but the price was not saved');
  await expect(page.locator('#add-price')).toHaveValue('12,34');
  await expect.poll(() => saved && saved.CSV).toContain('888111');
  failPrice = false;
  await page.locator('#add-submit').click();
  await expect.poll(() => savedPrices && savedPrices['888111']).toBe('12.34');
  await expect(page.locator('#dlg')).toBeVisible();
  expect(saved.CSV.split('\n').filter(line => line.includes('888111'))).toHaveLength(1);
});

test('a release can still be added without a price when private storage is unavailable', async ({ page }) => {
  const payload = collectionPayload();
  let saved;
  await seedOwner(page);
  await mockCloud(page, { owner: true, payload, priceLoadFailure: true, onSave: value => { saved = value; } });
  await mockCdDiscogs(page);
  await page.goto('/hosted.html');
  await openAddDialog(page);
  await expect(page.locator('#add-price')).toBeDisabled();
  await expect(page.locator('#add-price-hint')).toContainText('unavailable');
  await page.locator('#add-url').fill('888111');
  await page.locator('#add-lookup').click();
  await expect(page.locator('#add-submit')).toBeEnabled();
  await page.locator('#add-submit').click();
  await expect.poll(() => saved && saved.CSV).toContain('888111');
});

test('adding waits for the private price save before allowing the dialog to close', async ({ page }) => {
  let release, started;
  const gate = new Promise(resolve => { release = resolve; });
  const saving = new Promise(resolve => { started = resolve; });
  await seedOwner(page);
  await mockCloud(page, { owner: true, priceSaveGate: async () => { started(); await gate; } });
  await mockCdDiscogs(page);
  await page.goto('/hosted.html');
  await openAddDialog(page);
  await page.locator('#add-url').fill('888111');
  await page.locator('#add-lookup').click();
  await expect(page.locator('#add-submit')).toBeEnabled();
  await page.locator('#add-price').fill('12,34');
  try {
    await page.locator('#add-submit').click();
    await saving;
    await expect(page.locator('#add-submit')).toBeDisabled();
    await expect(page.locator('#add-close')).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(page.locator('#add-dlg')).toBeVisible();
  } finally { release(); }
  await expect(page.locator('#dlg')).toBeVisible();
});

test('mobile shelves and artists display three items per row', async ({ page }) => {
  const payload = collectionPayload();
  payload.CSV = 'Artist,Title,release_id,Format,CollectionFolder\n' +
    Array.from({ length: 4 }, (_, i) => `Artist ${i},Record ${i},${810000 + i},LP,Jazz\n`).join('') +
    Array.from({ length: 4 }, (_, i) => `CD Artist ${i},CD ${i},${820000 + i},CD,Jazz\n`).join('');
  payload.COVERS = {};
  payload.PORTRAITS = {};
  payload.EXTRA = {};
  await mockCloud(page, { payload });
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile')).toHaveCount(4);
  for (const width of [320, 390, 600]) {
    await page.setViewportSize({ width, height: 800 });
    for (const [view, selector] of [
      ['#vgrid', '#out .tile'],
      ['#vcd', '#out .cd-item'],
      ['#vartists', '#artists-view-grid .artists-view-card']
    ]) {
      await page.locator(view).click();
      const items = page.locator(selector);
      await expect(items).toHaveCount(view === '#vartists' ? 8 : 4);
      const boxes = await Promise.all([0, 1, 2, 3].map(i => items.nth(i).boundingBox()));
      expect(boxes[1].y).toBeCloseTo(boxes[0].y, 0);
      expect(boxes[2].y).toBeCloseTo(boxes[0].y, 0);
      expect(boxes[3].y).toBeGreaterThan(boxes[0].y);
      expect(boxes[2].x + boxes[2].width).toBeLessThanOrEqual(width);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test('hybrid SACD barcode lookup, direct preview and cloud reload preserve its CD layer', async ({ page }) => {
  const payload = collectionPayload(), searched = [];
  let saved;
  await seedOwner(page);
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const digits = '4547366033311';
      const left = ['0001101','0011001','0010011','0111101','0100011','0110001','0101111','0111011','0110111','0001011'];
      const alternate = ['0100111','0110011','0011011','0100001','0011101','0111001','0000101','0010001','0001001','0010111'];
      const right = ['1110010','1100110','1101100','1000010','1011100','1001110','1010000','1000100','1001000','1110100'];
      const parity = 'LGLLGG';
      const bars = '101' + [...digits.slice(1, 7)].map((d, i) => (parity[i] === 'L' ? left : alternate)[Number(d)]).join('') +
        '01010' + [...digits.slice(7)].map(d => right[Number(d)]).join('') + '101';
      const canvas = document.createElement('canvas');
      canvas.width = 640; canvas.height = 240;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#000';
      for (let i = 0; i < bars.length; i++) if (bars[i] === '1') ctx.fillRect(80 + i * 5, 40, 5, 160);
      return canvas.captureStream(10);
    };
  });
  await mockCloud(page, { owner: true, payload, onSave: value => { saved = value; Object.assign(payload, value); } });
  await mockCdDiscogs(page, {
    onSearch: params => searched.push([params.get('format'), params.get('page')]),
    search: params => {
      if (params.get('format') === 'CD') return { results: [], pagination: { pages: 0 } };
      return params.get('page') === '1' ? {
        results: [{ id: 6502590, type: 'release', title: 'SACD only', format: ['SACD', 'Stereo'] }],
        pagination: { pages: 2 }
      } : {
        results: [{ id: 6502589, type: 'release', title: 'Miles Davis - In A Silent Way', format: ['SACD', 'Hybrid', 'Stereo'], country: 'Japan' }],
        pagination: { pages: 2 }
      };
    },
    release: id => ({
      ...cdRelease(Number(id), 'SACD'),
      title: id === '6502589' ? 'In A Silent Way' : 'SACD only',
      formats: [{ name: 'SACD', qty: '1', descriptions: id === '6502589' ? ['Hybrid', 'Stereo'] : ['Stereo'] }],
      identifiers: [{ type: 'Barcode', value: '4547366033311' }]
    })
  });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await openAddDialog(page);
  await page.locator('#add-url').fill('https://www.discogs.com/release/6502590');
  await page.locator('#add-lookup').click();
  await expect(page.locator('#add-preview')).toContainText('SACD, Stereo');
  await page.locator('#add-url').fill('https://www.discogs.com/release/6502589-Miles-Davis-In-A-Silent-Way');
  await page.locator('#add-lookup').click();
  await expect(page.locator('#add-preview')).toContainText('SACD, Hybrid, Stereo');
  await page.locator('#add-scan').click();
  await expect(page.locator('#add-barcode')).toHaveValue('4547366033311');
  await expect(page.locator('.barcode-result')).toHaveCount(1);
  await page.locator('#add-barcode-more').click();
  await expect(page.locator('.barcode-result')).toHaveCount(2);
  expect(searched).toEqual(expect.arrayContaining([['CD', '1'], ['SACD', '1'], ['SACD', '2']]));
  expect(searched).not.toContainEqual(['CD', '2']);
  await page.locator('.barcode-result[data-release-id="6502589"]').click();
  await expect(page.locator('#add-preview')).toContainText('SACD, Hybrid, Stereo');
  await page.locator('#add-submit').click();
  await expect.poll(() => saved && saved.CSV).toContain('SACD, Hybrid, Stereo');
  await page.reload();
  await expect(page.locator('#vcd')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#out .cd-item')).toContainText('In A Silent Way');
  await expect(page.locator('#cd-count')).toHaveText('1');
  await expect(page.locator('#record-count')).toHaveText('1');
  await page.locator('#vgrid').click();
  await expect(page.locator('#out')).not.toContainText('In A Silent Way');
});

test('Add CD accepts single-layer Japanese SACDs by URL and barcode and preserves them after reload', async ({ page }) => {
  const payload = collectionPayload(), searches = [];
  let saved;
  const release = {
    ...cdRelease(19465855, 'SACD'),
    title: 'The Köln Concert', artists: [{ name: 'Keith Jarrett' }],
    formats: [{ name: 'SACD', qty: '1', descriptions: ['Stereo', 'Album', 'Reissue', 'Remastered'], text: 'SHM-SACD' }],
    year: 2021, country: 'Japan', labels: [{ name: 'ECM Records', catno: 'UCGU-9059' }],
    identifiers: [{ type: 'Barcode', value: '4 988031 431153' }]
  };
  await seedOwner(page);
  await mockCloud(page, { owner: true, payload, onSave: value => { saved = value; Object.assign(payload, value); } });
  await mockCdDiscogs(page, {
    onSearch: params => searches.push(Object.fromEntries(params)),
    search: params => {
      if (params.get('format') === 'CD') return { results: [], pagination: { pages: 0 } };
      return {
        results: params.get('page') === '1' ? [
          { id: 19465856, type: 'release', title: 'Vinyl edition', format: ['Vinyl', 'LP'] },
          { id: 19465857, type: 'release', title: 'Incorrect search metadata', format: ['SACD', 'Stereo'] }
        ] : [{ id: 19465855, type: 'release', title: 'Keith Jarrett - The Köln Concert', format: ['SACD', 'Stereo', 'Album', 'Reissue', 'Remastered'], country: 'Japan', catno: 'UCGU-9059' }],
        pagination: { pages: 2 }
      };
    },
    release: id => id === '19465857' ? {
      ...release, id: 19465857, formats: [{ name: 'Vinyl', descriptions: ['LP'] }]
    } : release
  });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await openAddDialog(page, 'cd');
  await page.locator('#add-url').fill('https://www.discogs.com/es/release/19465855-Keith-Jarrett-The-K%C3%B6ln-Concert');
  await page.locator('#add-lookup').click();
  await expect(page.locator('#add-preview')).toContainText('The Köln Concert');
  await expect(page.locator('#add-submit')).toBeEnabled();
  await page.locator('#add-barcode').fill('4988031431153');
  await page.locator('#add-barcode-search').click();
  await expect(page.locator('.barcode-result')).toHaveCount(1);
  await page.locator('.barcode-result').click();
  await expect(page.locator('#add-status')).toContainText('not a CD or SACD');
  await expect(page.locator('#add-submit')).toBeDisabled();
  await page.locator('#add-barcode-more').click();
  await expect(page.locator('.barcode-result')).toHaveCount(2);
  await expect(page.locator('#add-barcode-more')).toBeHidden();
  expect(searches.map(({ format, page }) => [format, page])).toEqual([['CD', '1'], ['SACD', '1'], ['SACD', '2']]);
  expect(searches.every(query => query.barcode === '4988031431153')).toBe(true);
  await page.locator('.barcode-result[data-release-id="19465855"]').click();
  await expect(page.locator('#add-preview')).toContainText('SACD, Stereo, Album, Reissue, Remastered');
  await expect(page.locator('#add-preview')).toContainText('UCGU-9059');
  await page.locator('#add-submit').click();
  await expect.poll(() => saved && saved.CSV).toContain('The Köln Concert');
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud.');
  await page.reload();
  await expect(page.locator('#vcd')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#out .cd-item')).toHaveCount(1);
  await expect(page.locator('#out')).toContainText('The Köln Concert');
  await expect(page.locator('#record-count')).toHaveText('1');
  await expect(page.locator('#cd-count')).toHaveText('1');
  await page.locator('#vgrid').click();
  await expect(page.locator('#out')).not.toContainText('The Köln Concert');
  await openAddDialog(page, 'cd');
  await page.locator('#add-barcode').fill('4988031431153');
  await page.locator('#add-barcode-search').click();
  await page.locator('#add-barcode-more').click();
  await expect(page.locator('.barcode-result[data-release-id="19465855"]')).toBeDisabled();
});

test('vinyl barcodes select a pressing, reject CD matches and save bonus-CD sets once', async ({ page }) => {
  const payload = collectionPayload();
  const searches = [];
  let saved;
  await seedOwner(page);
  await mockCloud(page, { owner: true, payload, onSave: value => { saved = value; Object.assign(payload, value); } });
  await mockCdDiscogs(page, {
    onSearch: params => { searches.push(Object.fromEntries(params)); },
    search: params => {
      if (params.get('barcode') !== '0077774615225' || params.get('format') !== 'Vinyl') return { results: [], pagination: { pages: 0 } };
      return {
        results: params.get('page') === '1' ? [
          { id: 999123, type: 'release', title: 'Already owned pressing', format: ['Vinyl', 'LP'] },
          { id: 888112, type: 'release', title: 'Mismatched pressing', format: ['Vinyl'] },
          { id: 888113, type: 'release', title: 'CD edition', format: ['CD'] },
          { id: 888114, type: 'release', title: 'CD-led set', format: ['CD', 'Vinyl'] },
          { id: 888115, type: 'release', title: 'Not a record', format: ['Not Vinyl'] }
        ] : [{ id: 888111, type: 'release', title: 'Vinyl with bonus CD', format: ['Vinyl', 'LP', 'CD'], country: 'Europe', catno: 'LP-123' }],
        pagination: { pages: 2 }
      };
    },
    release: id => {
      if (id === '888112') return cdRelease(Number(id));
      return {
        ...cdRelease(Number(id), 'Vinyl'), title: 'Vinyl Barcode Album',
        formats: [{ name: 'Vinyl', qty: '2', descriptions: ['LP', 'Album'] }, { name: 'CD', qty: '1' }],
        identifiers: [{ type: 'Barcode', value: '0077774615225' }]
      };
    }
  });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await openAddDialog(page, 'record');
  await expect(page.locator('#add-barcode')).toBeFocused();
  await page.getByRole('textbox', { name: 'Record barcode', exact: true }).fill('invalid');
  await page.getByRole('button', { name: 'Find record releases', exact: true }).click();
  await expect(page.locator('#add-status')).toContainText('digit barcode');
  expect(searches).toHaveLength(0);
  await page.locator('#add-barcode').fill('12345678');
  await page.locator('#add-barcode-search').click();
  await expect(page.locator('#add-status')).toContainText('No vinyl releases found');
  await page.locator('#add-barcode').fill('0 07777-4615225');
  await page.locator('#add-barcode').press('Enter');
  await expect(page.locator('.barcode-result')).toHaveCount(2);
  await expect(page.locator('.barcode-result[data-release-id="999123"]')).toBeDisabled();
  await page.locator('.barcode-result[data-release-id="888112"]').click();
  await expect(page.locator('#add-status')).toContainText('not a vinyl record');
  await expect(page.locator('#add-submit')).toBeDisabled();
  await page.locator('#add-barcode-more').click();
  await expect(page.locator('.barcode-result')).toHaveCount(3);
  await expect(page.locator('#add-barcode-more')).toBeHidden();
  expect(searches.every(query => query.format === 'Vinyl')).toBe(true);
  expect(searches.at(-1)).toMatchObject({ barcode: '0077774615225', page: '2' });
  await page.locator('.barcode-result[data-release-id="888111"]').click();
  await expect(page.locator('#add-preview')).toContainText('2xVinyl, CD, LP, Album');
  await page.locator('#add-folder').fill('Rock');
  await page.locator('#add-submit').click();
  await expect.poll(() => saved && saved.CSV).toContain('Vinyl Barcode Album');
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud.');
  expect(saved.CSV.split('\n').filter(line => line.includes('Vinyl Barcode Album'))).toHaveLength(1);
  expect(saved.CSV).toContain('0077774615225');
  expect(saved.CSV).toContain('Rock');
  expect(saved.COVERS['888111']).toMatch(/^[a-f0-9]{64}$/);
  await expect(page.getByRole('dialog', { name: 'Record details' }).locator('.record-actions')).toBeVisible();
  await page.locator('#dlg .x').click();
  await page.reload();
  await expect(page.locator('#out .tile')).toHaveCount(2);
  await expect(page.locator('#record-count')).toHaveText('2');
  await expect(page.locator('#cd-count')).toHaveText('1');
  await page.locator('#vcd').click();
  await expect(page.locator('#out .cd-item')).toHaveCount(1);
  await expect(page.locator('#out .cd-item')).toContainText('Vinyl Barcode Album');
  await expect(page.locator('#out .cd-item')).toContainText('CD · also in Records');
  await openAddDialog(page, 'record');
  await page.locator('#add-barcode').fill('0077774615225');
  await page.locator('#add-barcode-search').click();
  await page.locator('#add-barcode-more').click();
  await expect(page.locator('.barcode-result[data-release-id="888111"]')).toBeDisabled();
});

test('adding a release reports storage failure and can retry with the artwork-free fallback', async ({ page }) => {
  const payload = collectionPayload();
  let saved;
  await seedOwner(page);
  await mockCloud(page, { owner: true, payload, onSave: value => { saved = value; Object.assign(payload, value); } });
  await mockCdDiscogs(page);
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await openAddDialog(page);
  await page.locator('#add-url').fill('888111');
  await page.locator('#add-lookup').click();
  await expect(page.locator('#add-submit')).toBeEnabled();
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    window.failReleaseSave = 'all';
    Storage.prototype.setItem = function(key, value) {
      if (key === 'fs-user-records-v4' &&
          (window.failReleaseSave === 'all' || JSON.parse(value).some(record => record.img))) {
        throw new DOMException('Simulated full storage', 'QuotaExceededError');
      }
      return setItem.call(this, key, value);
    };
  });
  await page.locator('#add-submit').click();
  await expect(page.locator('#add-status')).toContainText('could not be saved');
  await expect(page.locator('#notice.error')).toBeVisible();
  await expect(page.locator('#add-preview')).toBeVisible();
  await expect(page.locator('#cd-count')).toHaveText('0');
  expect(saved).toBeUndefined();
  expect(await page.evaluate(() => localStorage.getItem('fs-user-records-v4'))).toBeNull();
  await page.locator('#notice-close').click();
  await page.evaluate(() => { window.failReleaseSave = 'images'; });
  await page.locator('#add-submit').click();
  await expect.poll(() => saved && saved.CSV).toContain('Barcode Test Album');
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud.');
  expect(saved.COVERS['888111']).toMatch(/^[a-f0-9]{64}$/);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('fs-user-records-v4')).find(record => record.id === 888111).img)).toBe('');
  await page.reload();
  await expect(page.locator('#out .cd-item')).toHaveCount(1);
  await expect(page.locator('#out .cd-item img')).toBeVisible();
});

test('local removal blocks failed writes and remains durable if later cleanup fails', async ({ page }) => {
  await page.addInitScript(() => {
    if (localStorage.getItem('removal-fixture-seeded')) return;
    localStorage.setItem('removal-fixture-seeded', '1');
    localStorage.setItem('rcImportedCSV',
      'Artist,Title,release_id,Format,App Last Modified,CD Comments\n' +
      'Removal artist,Removal test CD,999991,CD,2026-01-01T00:00:00.000Z,Keep these comments\n');
    localStorage.setItem('rcImportedAt', '2099-01-01T00:00:00.000Z');
  });
  await page.goto(pathToFileURL(join(__dirname, '..', '..', 'index.html')).href + '#view=cd');
  const release = page.locator('#out .cd-item').filter({ hasText: 'Removal test CD' });
  await release.click();
  await page.locator('#dlg summary').filter({ hasText: 'Release details' }).click();
  page.once('dialog', dialog => dialog.dismiss());
  await page.locator('#dlg [data-remove]').click();
  await expect(page.locator('#dlg')).toBeVisible();
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (['rcRemoved_v1', 'fs-user-records-v4', 'rcEdits_v1'].includes(key)) {
        throw new DOMException('Simulated full storage', 'QuotaExceededError');
      }
      return setItem.call(this, key, value);
    };
  });
  page.on('dialog', dialog => dialog.accept());
  await page.locator('#dlg [data-remove]').click();
  await expect(page.locator('#notice-message')).toContainText('has not been removed');
  await expect(page.locator('#dlg')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Comments', exact: true })).toHaveValue('Keep these comments');
  await page.reload();
  await release.click();
  await page.locator('#dlg summary').filter({ hasText: 'Release details' }).click();
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === 'fs-user-records-v4') throw new DOMException('Simulated full storage', 'QuotaExceededError');
      return setItem.call(this, key, value);
    };
  });
  await page.locator('#dlg [data-remove]').click();
  await expect(page.locator('#dlg')).not.toBeVisible();
  await expect(page.locator('#notice-message')).toContainText('Could not save locally added releases');
  await expect(release).toHaveCount(0);
  await page.reload();
  await expect(page.locator('#out .cd-collection')).toBeVisible();
  await expect(release).toHaveCount(0);
});

test('mobile genre dropdown stays compact and syncs counts and selection with desktop and CDs', async ({ page }) => {
  const payload = {
    CSV: 'Artist,Title,release_id,Format,CollectionFolder\n' +
      'Artist A,Record A,777401,LP,Jazz\nArtist B,Record B,777402,LP,Rock\n' +
      'Artist C,CD C,777403,CD,Jazz\nArtist D,CD D,777404,CD,Jazz\nArtist E,CD E,777405,CD,Rock\n',
    META: {}, EXTRA: {}, COVERS: {}, PORTRAITS: {}
  };
  await page.setViewportSize({ width: 390, height: 844 });
  await mockCloud(page, { payload });
  await page.goto('/hosted.html#folder=Rock');
  await expect(page.locator('#out .tile')).toHaveCount(1);
  await page.locator('#filters-btn').click();
  const genres = page.getByRole('combobox', { name: 'Genre', exact: true });
  await expect(genres).toHaveValue('Rock');
  await expect(genres.locator('option')).toHaveText(['All (2)', 'Jazz (1)', 'Rock (1)']);
  await expect(page.locator('#filters-body .chip').first()).toBeHidden();
  expect((await page.locator('#genre-filters').boundingBox()).height).toBeLessThanOrEqual(100);
  await genres.selectOption('Jazz');
  await expect(page.locator('#filters-show')).toHaveText('Show 1 record');
  await page.locator('#filters-show').click();
  await page.locator('#vcd').click();
  await expect(page.locator('#out .cd-item')).toHaveCount(2);
  await page.locator('#filters-btn').click();
  await expect(genres).toHaveValue('Jazz');
  await expect(genres.locator('option')).toHaveText(['All (3)', 'Jazz (2)', 'Rock (1)']);
  await page.setViewportSize({ width: 1152, height: 900 });
  await expect(page.locator('#filters-dlg')).not.toBeVisible();
  await expect(page.locator('.bar > #chips')).toBeVisible();
  await expect(page.locator('#chips [data-folder="Jazz"]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#chips [data-folder="Rock"]').click();
  await expect(page.locator('#out .cd-item')).toHaveCount(1);
  await page.setViewportSize({ width: 320, height: 844 });
  await page.locator('#filters-btn').click();
  await expect(genres).toHaveValue('Rock');
  await genres.selectOption('All');
  await page.locator('#filters-show').click();
  await expect(page.locator('#out .cd-item')).toHaveCount(3);
  await expect(page.locator('[data-clear-filter="folder"]')).toHaveCount(0);
});

test('Records and CDs search consecutive phrases in artist, album and individual track names only', async ({ page }) => {
  const payload = collectionPayload();
  payload.CSV = 'Artist,Title,release_id,Format,CollectionFolder,Label,Catalog#,Collection Revision Notes,Collection Extra Notes,CD Comments\n' +
    'Gr\u00e1nt Green,Green Street,777001,LP + CD,Jazz,labelmarker,catmarker,vinylmarker,extramarker,commentmarker\n' +
    'Bennie Green,Back On The Scene,777002,LP + CD,Jazz,,,,,\n' +
    "George Kawaguchi,George And Sleepy,777003,LP + CD,Jazz,,,,,\n" +
    'Green,Street,777004,LP + CD,Jazz,,,,,\n' +
    'Boundary Artist,Separate Tracks,777005,LP + CD,Jazz,,,,,\n';
  payload.EXTRA = { credits: {
    '777001': { comp: 'composermarker', pers: [{ n: 'musicianmarker', r: 'Piano' }], trk: ['Main Theme'] },
    '777002': { trk: ['Green Street'] },
    '777003': { trk: ['On Green Dolphin Street', 'The Breeze And I'] },
    '777005': { trk: ['Green', 'Street'] }
  } };
  payload.COVERS = {}; payload.PORTRAITS = {};
  await mockCloud(page, { payload });
  await page.goto('/hosted.html');
  for (const view of ['grid', 'cd']) {
    await page.locator(view === 'cd' ? '#vcd' : '#vgrid').click();
    const items = page.locator(view === 'cd' ? '#out .cd-item' : '#out .tile');
    await expect(items).toHaveCount(5);
    for (const term of ['green street', '  GREEN   STREET  ']) {
      await page.locator('#q').fill(term);
      await expect(page.locator('#count')).toContainText('Search: ' + term);
      await expect(items).toHaveCount(2);
      await expect(items.filter({ hasText: 'Green Street' })).toHaveCount(1);
      await expect(items.filter({ hasText: 'Back On The Scene' })).toHaveCount(1);
    }
    for (const [term, title] of [['grant green', 'Green Street'], ['back on the scene', 'Back On The Scene'], ['the breeze and i', 'George And Sleepy']]) {
      await page.locator('#q').fill(term);
      await expect(page.locator('#count')).toContainText('Search: ' + term);
      await expect(items).toHaveCount(1);
      await expect(items).toContainText(title);
    }
    for (const term of ['vinylmarker', 'extramarker', 'commentmarker', 'labelmarker', 'catmarker', 'composermarker', 'musicianmarker', 'Jazz']) {
      await page.locator('#q').fill(term);
      await expect(page.locator('#count')).toContainText('Search: ' + term);
      await expect(items).toHaveCount(0);
    }
    await page.locator('#q').fill('');
    await expect(items).toHaveCount(5);
  }
});

test('mixed releases share both views without duplicating saves or exposing vinyl controls in CDs', async ({ page }) => {
  const payload = collectionPayload();
  payload.CSV = 'Artist,Title,release_id,Format,CollectionFolder,Collection # of Auditions,Music Classification,Rating,Country,Barcode,Collection Revision Notes,Collection Extra Notes,Released,Recording Year Start,Recording Year End,Recording Date Status\n' +
    'Media Test Artist,Vinyl with bonus CD,777001,LP + CD,Jazz,4,S-Tier,5,Europe,4006381333931,Vinyl notes,Vinyl other notes,2000,1959,1959,user\n' +
    'Media Test Artist,CD with bonus DVD,777002,CD + DVD,Jazz,99,S-Tier,5,Europe,4006381333931,Original CD note,Original CD other note,2001,1999,1999,user\n' +
    'Media Test Artist,CD box set,777003,Box Set + 2xCD,Rock,88,S-Tier,4,US,123456789012,Box notes,Box other notes,2021,2020,2020,user\n' +
    'Media Test Artist,Vinyl box set,777004,Box Set + 2xLP + CD,Rock,2,B-Tier,4,US,123456789012,Vinyl box notes,Vinyl box other notes,2021,2020,2020,user\n';
  payload.COVERS = { '777001': HASH };
  payload.PORTRAITS = { 'media test artist': PORTRAIT_HASH };
  let saved;
  await seedOwner(page);
  await page.addInitScript(() => {
    localStorage.setItem('rcQueue_v1', JSON.stringify(['id:777001', 'id:777002', 'id:777004']));
  });
  await mockCloud(page, { owner: true, payload, onSave: value => { saved = value; Object.assign(payload, value); } });
  await mockCdDiscogs(page);
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await expect(page.locator('#record-count')).toHaveText('2');
  await expect(page.locator('#cd-count')).toHaveText('4');
  await expect(page.locator('#stats')).not.toContainText(/bonus CDs/i);
  await expect(page.locator('#stats')).toContainText(/6\s*plays/);
  await expect(page.locator('#stats')).toContainText(/1\s*S-tier/);
  await expect(page.locator('#out .tile')).toHaveCount(2);
  await expect(page.locator('#out')).not.toContainText('CD with bonus DVD');
  await expect(page.locator('#queue-btn')).toHaveText('Play next (2)');
  await openBrowseControls(page);
  await page.locator('#queue-btn').click();
  await expect(page.locator('#queue-list .queue-item')).toHaveCount(2);
  await expect(page.locator('#queue-list')).not.toContainText('CD with bonus DVD');
  await page.getByRole('button', { name: 'Move down: Vinyl with bonus CD', exact: true }).click();
  await expect(page.locator('#queue-list .open-record').first()).toContainText('Vinyl box set');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('rcQueue_v1')))).toEqual(['id:777004', 'id:777002', 'id:777001']);
  await page.locator('#queue-close').click();
  await page.locator('#vtable').click();
  await expect(page.locator('#out tbody tr')).toHaveCount(2);
  await openBrowseControls(page);
  await page.locator('#tier').selectOption('B');
  await openBrowseControls(page);
  await page.locator('#fmt').selectOption('2xLP');
  await page.locator('#vcd').click();
  await expect(page.locator('#out .cd-item')).toHaveCount(4);
  await expect(page.locator('#out .cd-item').filter({ hasText: 'CD · also in Records' })).toHaveCount(2);
  await expect(page.locator('#count')).toContainText('Showing 4 of 4 CD entries');
  await expect(page.locator('#chips button[data-folder="Jazz"] .n')).toHaveText('2');
  for (const id of ['tier', 'fmt', 'mono', 'less', 'random', 'queue-btn']) {
    await expect(page.locator('#' + id)).toBeHidden();
  }
  await page.locator('#out .cd-item').filter({ hasText: 'CD with bonus DVD' }).click();
  const details = page.getByRole('dialog', { name: 'CD details' });
  await expect(details).toBeVisible();
  await expect(details.locator('.about')).not.toHaveAttribute('open');
  await details.locator('.about summary').click();
  await expect(details.locator('.about p').first()).toBeVisible();
  await expect(details).toContainText('Europe');
  await expect(details).toContainText('4006381333931');
  await expect(details.locator('.record-actions, .record-classifications, .phono-note, [data-plays], [data-play], [data-queue-add]')).toHaveCount(0);
  await expect(details.locator('dt').filter({ hasText: /^(Rating|Plays)$/ })).toHaveCount(0);
  await expect(details.locator('.recording-fold')).toBeVisible();
  await expect(details.locator('[data-recorded]')).toHaveText('1999');
  await expect(details.locator('dt').filter({ hasText: /^Released$/ })).toHaveCount(1);
  await details.getByText('Release details', { exact: true }).click();
  await details.getByRole('combobox', { name: 'Folder', exact: true }).selectOption('Rock');
  await expect(details.locator('.about')).toHaveAttribute('open');
  await expect(page.locator('#chips button[data-folder="Jazz"] .n')).toHaveText('1');
  await details.getByRole('combobox', { name: 'Folder', exact: true }).selectOption('Jazz');
  await expect(page.locator('#chips button[data-folder="Jazz"] .n')).toHaveText('2');
  await expect(details.locator('.jazz-style-fold')).toHaveCount(1);
  const notes = details.getByRole('textbox', { name: 'Comments', exact: true });
  await expect(details.locator('textarea')).toHaveCount(1);
  await expect(details.locator('[data-edit="n"], [data-edit="x"]')).toHaveCount(0);
  await expect(notes).toHaveValue('');
  await notes.fill('Updated CD comments');
  await expect.poll(() => saved && saved.CSV).toContain('Updated CD comments');
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud.');
  expect(saved.CSV).toContain('CD Comments');
  expect(saved.CSV).toContain('Original CD note');
  expect(saved.CSV).toContain('Original CD other note');
  expect(saved.CSV.split('\n').find(line => line.includes('CD with bonus DVD'))).toContain(',99,,');
  expect(saved.CSV.split('\n').find(line => line.includes('CD with bonus DVD'))).toContain('S-Tier');
  expect(saved.CSV.split('\n').find(line => line.includes('CD with bonus DVD'))).toContain(',1999,1999,');
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(page.locator('#out .cd-item')).toHaveCount(4);
  await page.locator('#out .cd-item').filter({ hasText: 'CD with bonus DVD' }).click();
  await expect(page.getByRole('dialog', { name: 'CD details' }).getByRole('textbox', { name: 'Comments', exact: true })).toHaveValue('Updated CD comments');
  await page.keyboard.press('Escape');
  await page.locator('#out .cd-item').filter({ hasText: 'Vinyl with bonus CD' }).click();
  const bonusDetails = page.getByRole('dialog', { name: 'CD details' });
  await expect(bonusDetails).toContainText('CD · also in Records');
  await expect(bonusDetails.locator('.record-actions, .phono-note, [data-plays], [data-play], [data-queue-add]')).toHaveCount(0);
  await expect(bonusDetails.locator('.recording-fold')).toBeVisible();
  await expect(bonusDetails.locator('[data-recorded]')).toHaveText('1959');
  await expect(bonusDetails.locator('textarea')).toHaveCount(1);
  await expect(bonusDetails.locator('[data-edit="n"], [data-edit="x"]')).toHaveCount(0);
  await bonusDetails.getByRole('textbox', { name: 'Comments', exact: true }).fill('Bonus CD comments only');
  await bonusDetails.getByRole('button', { name: 'Open in Records', exact: true }).click();
  const linkedRecord = page.getByRole('dialog', { name: 'Record details' });
  await expect(linkedRecord.locator('.record-actions')).toBeVisible();
  await expect(linkedRecord).toContainText('Vinyl with bonus CD');
  const recordNotes = linkedRecord.getByRole('textbox', { name: 'NOTES', exact: true });
  await expect(recordNotes).toHaveValue('Vinyl notes\n\nVinyl other notes');
  await recordNotes.fill('Updated vinyl notes');
  await linkedRecord.getByRole('button', { name: 'Open CD view', exact: true }).click();
  await expect(bonusDetails.getByRole('textbox', { name: 'Comments', exact: true })).toHaveValue('Bonus CD comments only');
  await expect(bonusDetails.locator('.record-actions')).toHaveCount(0);
  await expect.poll(() => saved && saved.CSV).toContain('Bonus CD comments only');
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud.');
  expect(saved.CSV.split('\n').filter(line => line.includes('Vinyl with bonus CD'))).toHaveLength(1);
  expect(saved.CSV.split('\n').find(line => line.includes('Vinyl with bonus CD'))).toContain(',4,,');
  expect(saved.CSV.split('\n').find(line => line.includes('Vinyl with bonus CD'))).toContain('S-Tier');
  expect(saved.CSV.split('\n').find(line => line.includes('Vinyl with bonus CD'))).toContain(',1959,1959,');
  expect(saved.CSV.trim().split('\n')).toHaveLength(5);
  await page.keyboard.press('Escape');
  await page.locator('#vgrid').click();
  await expect(page.locator('#tier')).toHaveValue('B');
  await expect(page.locator('#fmt')).toHaveValue('2xLP');
  await expect(page.locator('#out .tile')).toHaveCount(0);
  await openBrowseControls(page);
  await page.locator('#reset-filters-btn').click();
  await expect(page.locator('#out .tile')).toHaveCount(2);
  await page.locator('#out .tile').filter({ hasText: 'Vinyl with bonus CD' }).click();
  await expect(page.getByRole('dialog', { name: 'Record details' }).locator('.record-actions')).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Record details' }).locator('.phono-note')).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Record details' }).locator('.recording-fold')).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Record details' }).locator('[data-recorded]')).toHaveText('1959');
  await expect(page.getByRole('dialog', { name: 'Record details' }).getByRole('textbox', { name: 'NOTES', exact: true })).toHaveValue('Updated vinyl notes');
  await expect(page.getByRole('dialog', { name: 'Record details' }).getByRole('textbox', { name: 'Comments', exact: true })).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Record details' }).locator('[data-plays]')).toHaveText('4');
  await page.getByRole('dialog', { name: 'Record details' }).locator('[data-artist]').first().click();
  await expect(page.locator('#artist-dlg')).toContainText('2 records · 4 CDs');
  await expect(page.locator('#artist-dlg')).toContainText('6 plays');
  await page.locator('#artist-dlg .a-work').filter({ hasText: 'CD with bonus DVD' }).click();
  await expect(page.getByRole('dialog', { name: 'CD details' }).locator('.record-actions, .phono-note')).toHaveCount(0);
  await page.locator('#dlg .x').click();
  await page.locator('#vcd').click();
  await expect(page).toHaveURL(/view=cd/);
  await page.reload();
  await page.locator('#out .cd-item').filter({ hasText: 'Vinyl with bonus CD' }).click();
  await expect(page.getByRole('dialog', { name: 'CD details' }).getByRole('textbox', { name: 'Comments', exact: true })).toHaveValue('Bonus CD comments only');
});

test('CD-specific comments persist offline and survive an HTML backup', async ({ page }, testInfo) => {
  await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
  await page.goto(pathToFileURL(join(__dirname, '..', '..', 'index.html')).href);
  await page.locator('#vcd').click();
  await page.locator('#out .cd-item').filter({ hasText: 'Omega Alive' }).click();
  const chips = await page.locator('#chips button').first().elementHandle();
  const queue = await page.locator('#queue-list li').first().elementHandle();
  await page.getByRole('textbox', { name: 'Comments', exact: true }).fill('Offline CD comments, with "quotes"\nand another line');
  await page.locator('#dlg .x').click();
  await page.locator('#q').fill('Omega Alive');
  await expect(page.locator('#count')).toContainText('Search: Omega Alive');
  await expect(page.locator('#out .cd-item')).toHaveCount(1);
  expect(await chips.evaluate(node => node.isConnected)).toBe(true);
  expect(await queue.evaluate(node => node.isConnected)).toBe(true);
  await openBrowseControls(page);
  await page.locator('#reset-filters-btn').click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('fs-state-v4')).q)).toBe('');
  await expect(page).not.toHaveURL(/q=/);
  await page.reload();
  await page.locator('#out .cd-item').filter({ hasText: 'Omega Alive' }).click();
  await expect(page.getByRole('textbox', { name: 'Comments', exact: true })).toHaveValue('Offline CD comments, with "quotes"\nand another line');
  await page.locator('#dlg .x').click();
  await page.locator('#collection-tools > summary').click();
  const downloaded = page.waitForEvent('download');
  await page.locator('#save-html-to-btn').click();
  const backup = testInfo.outputPath('cd-comments-backup.html');
  await (await downloaded).saveAs(backup);
  await page.evaluate(() => localStorage.clear());
  await page.goto(pathToFileURL(backup).href);
  await page.locator('#vcd').click();
  await page.locator('#out .cd-item').filter({ hasText: 'Omega Alive' }).click();
  await expect(page.getByRole('textbox', { name: 'Comments', exact: true })).toHaveValue('Offline CD comments, with "quotes"\nand another line');
});

test('an empty CD catalogue reports zero CDs and filtered exports stay empty', async ({ page }, testInfo) => {
  await mockCloud(page);
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile')).toHaveCount(1);
  await expect(page.locator('#cd-count')).toHaveText('0');
  await page.locator('#vcd').click();
  await expect(page.locator('#count')).toContainText('Showing 0 of 0 CD entries');
  await expect(page.locator('#out .empty')).toContainText('No CDs');
  await page.locator('#collection-tools > summary').click();
  await page.locator('#export-btn').click();
  const downloaded = page.waitForEvent('download');
  await page.locator('#export-filtered').click();
  const download = await downloaded;
  const path = testInfo.outputPath('empty-cds.csv');
  await download.saveAs(path);
  expect(readFileSync(path, 'utf8').trim().split(/\r?\n/)).toHaveLength(1);
  await expect(page.locator('#export-status')).toContainText('0 records · 0 CDs');
});

test('CD search validates input, handles no matches, and paginates release choices', async ({ page }) => {
  await seedOwner(page);
  await mockCloud(page, { owner: true });
  let searches = 0;
  await mockCdDiscogs(page, {
    onSearch: () => { searches++; },
    search: params => params.get('barcode') === '123456789012' ?
      { results: [], pagination: { page: 1, pages: 0, items: 0 } } : {
        results: [{ id: 888110 + Number(params.get('page')), type: 'release', title: 'Page ' + params.get('page'), format: ['CD'] }],
        pagination: { page: Number(params.get('page')), pages: 2, items: 2 }
      }
  });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await openAddDialog(page);
  await page.locator('#add-barcode').fill('abc');
  await page.locator('#add-barcode-search').click();
  await expect(page.locator('#add-status')).toContainText('digit barcode');
  expect(searches).toBe(0);
  await page.locator('#add-barcode').fill('123456789012');
  await page.locator('#add-barcode-search').click();
  await expect(page.locator('#add-status')).toContainText('No CD or SACD releases found');
  await page.route('**/.netlify/functions/discogs?barcode=123456789012&page=1&format=CD', route =>
    route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'Discogs barcode search needs DISCOGS_TOKEN on the server' }) }));
  await page.locator('#add-barcode-search').click();
  await expect(page.locator('#add-status')).toContainText('DISCOGS_TOKEN');
  await expect(page.locator('#add-submit')).toBeDisabled();
  await page.locator('#add-barcode').fill('4006381333931');
  await page.locator('#add-barcode-search').click();
  await expect(page.locator('.barcode-result')).toHaveCount(1);
  await page.locator('#add-barcode-more').click();
  await expect(page.locator('.barcode-result')).toHaveCount(2);
  await expect(page.locator('#add-barcode-more')).toBeHidden();
});

test('CD previews reject vinyl, discard changed releases and update folders without refetching', async ({ page }) => {
  await seedOwner(page);
  let saved;
  await mockCloud(page, { owner: true, onSave: value => { saved = value; } });
  let resolveRelease, requested = false, releaseRequests = 0;
  const gate = new Promise(resolve => { resolveRelease = resolve; });
  await mockCdDiscogs(page, { release: async id => {
    releaseRequests++;
    if (id === '888112') { requested = true; await gate; }
    return cdRelease(Number(id), id === '888111' ? 'Vinyl' : 'CD');
  } });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await openAddDialog(page);
  await page.locator('#add-url').fill('888111');
  await page.locator('#add-lookup').click();
  await expect(page.locator('#add-status')).toContainText('not a CD');
  await expect(page.locator('#add-submit')).toBeDisabled();
  try {
    await page.locator('#add-url').fill('888112');
    await page.locator('#add-lookup').click();
    await expect.poll(() => requested).toBe(true);
    await page.locator('#add-folder').fill('Rock');
    await page.locator('#add-url').fill('888113');
    const response = page.waitForResponse(url => new URL(url.url()).searchParams.get('id') === '888112');
    resolveRelease();
    await response;
    await expect(page.locator('#add-submit')).toBeDisabled();
    await expect(page.locator('#add-preview')).toBeHidden();
  } finally { resolveRelease(); }
  await page.locator('#add-close').click();
  await openAddDialog(page, 'record');
  await expect(page.locator('#add-barcode-fields')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Record barcode', exact: true })).toBeVisible();
  await page.locator('#add-url').fill('888111');
  await page.locator('#add-lookup').click();
  await expect(page.locator('#add-preview')).toContainText('2xVinyl, Album');
  await expect(page.locator('#add-submit')).toBeEnabled();
  const requestsAfterPreview = releaseRequests;
  const cover = await page.locator('#add-preview img').getAttribute('src');
  await page.locator('#add-folder').fill('Rock');
  await expect(page.locator('#add-submit')).toBeEnabled();
  await expect(page.locator('#add-preview')).toContainText('Rock');
  await expect(page.locator('#add-preview img')).toHaveAttribute('src', cover);
  await page.locator('#add-folder').fill('');
  await expect(page.locator('#add-preview')).toContainText('Jazz');
  await page.locator('#add-folder').fill('New folder');
  await expect(page.locator('#add-preview')).toContainText('New folder');
  expect(releaseRequests).toBe(requestsAfterPreview);
  await page.locator('#add-submit').click();
  await expect(page.locator('#dlg')).toContainText('Barcode Test Album');
  await page.getByRole('dialog', { name: 'Record details' }).getByText('Release details', { exact: true }).click();
  await expect(page.locator('#dlg select[data-edit="g"]')).toHaveValue('New folder');
  await expect.poll(() => saved && saved.CSV).toContain('New folder');
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud.');
});

for (const mode of ['cd', 'record']) {
  test('camera permission denial leaves manual barcode entry available for ' + mode, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await seedOwner(page);
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Denied', 'NotAllowedError'); };
    });
    await mockCloud(page, { owner: true });
    await mockCdDiscogs(page);
    await page.goto('/hosted.html');
    await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
    await openAddDialog(page, mode);
    await page.locator('#add-scan').click();
    await expect(page.locator('#add-camera-status')).toContainText('permission was denied');
    await expect(page.locator('#add-camera')).toBeHidden();
    await expect(page.locator('#add-scan')).toBeEnabled();
    await page.locator('#add-barcode').fill('4006381333931');
    await page.locator('#add-barcode-search').click();
    await expect(page.locator('.barcode-result')).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });

  test('camera decodes a real EAN barcode locally and stops its stream for ' + mode, async ({ page }) => {
    await seedOwner(page);
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        const canvas = document.createElement('canvas');
        canvas.width = 640; canvas.height = 240;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 640, 240);
        // EAN-13 fixture for 4006381333931, including guard bars.
        const bars = '10100011010100111010111101111010001001011001101010100001010000101000010111010010000101100110101';
        ctx.fillStyle = '#000';
        for (let i = 0; i < bars.length; i++) if (bars[i] === '1') ctx.fillRect(80 + i * 5, 40, 5, 160);
        window.cdTestStream = canvas.captureStream(10);
        return window.cdTestStream;
      };
    });
    await mockCloud(page, { owner: true });
    await mockCdDiscogs(page);
    await page.goto('/hosted.html');
    await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
    await openAddDialog(page, mode);
    await page.locator('#add-scan').click();
    await expect(page.locator('#add-barcode')).toHaveValue('4006381333931');
    await expect(page.locator('.barcode-result')).toHaveCount(2);
    expect(await page.evaluate(() => window.cdTestStream.getTracks().every(track => track.readyState === 'ended'))).toBe(true);
  });
}

test('a portrait camera feed fills a landscape scanner preview without stretching', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedOwner(page);
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 360; canvas.height = 640;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      window.portraitTestStream = canvas.captureStream(10);
      return window.portraitTestStream;
    };
  });
  await mockCloud(page, { owner: true });
  await mockCdDiscogs(page);
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await openAddDialog(page);
  await page.locator('#add-scan').click();
  const video = page.locator('#add-video');
  await expect.poll(() => video.evaluate(node => node.videoHeight)).toBe(640);
  for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
    await page.setViewportSize(viewport);
    const preview = await video.boundingBox();
    expect(preview.width / preview.height).toBeCloseTo(16 / 9, 2);
    await expect(video).toHaveCSS('object-fit', 'cover');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  }
  await page.locator('#add-close').click();
  expect(await page.evaluate(() => window.portraitTestStream.getTracks().every(track => track.readyState === 'ended'))).toBe(true);
});

test('closing the CD dialog during a camera permission request stops a late stream', async ({ page }) => {
  await seedOwner(page);
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => new Promise(resolve => { window.resolveCdCamera = resolve; });
  });
  await mockCloud(page, { owner: true });
  await mockCdDiscogs(page);
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await openAddDialog(page);
  await page.locator('#add-scan').click();
  await expect.poll(() => page.evaluate(() => typeof window.resolveCdCamera)).toBe('function');
  await page.locator('#add-close').click();
  await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    window.cdTestStream = canvas.captureStream();
    window.resolveCdCamera(window.cdTestStream);
  });
  await expect.poll(() => page.evaluate(() => window.cdTestStream.getTracks().every(track => track.readyState === 'ended'))).toBe(true);
  await expect(page.locator('#add-dlg')).not.toBeVisible();
});

test('album summary receives saved recording dates and collection credits', async ({ page }) => {
  await seedOwner(page);
  const payload = collectionPayload();
  let saved, summaryCalls = 0, failSummary = false;
  payload.CSV = 'Artist,Title,release_id,CollectionFolder,Recording Year Start,Recording Year End,Recording Source URL,Recording Date Status\n' +
    'Cloud Test Artist,Cloud Test Album,999123,Jazz,1958,1959,https://example.org/source,verified\n';
  await mockCloud(page, { owner: true, payload, onSave: value => { saved = value; Object.assign(payload, value); } });
  await page.route('**/.netlify/functions/discogs?status=1', route =>
    route.fulfill({ json: { ai: true, discogsToken: true } }));
  let summaryRequest;
  await page.route('**/.netlify/functions/summary', route => {
    summaryCalls++;
    summaryRequest = route.request().postDataJSON();
    if (failSummary) return route.fulfill({ status: 502, json: { error: 'Invalid album summary' } });
    return route.fulfill({ json: { text: 'Album context.\n\nListening details.', styles: [] } });
  });
  await page.goto('/hosted.html');
  await page.locator('#out .tile').click();
  const about = page.locator('#dlg .about');
  await expect(about).not.toHaveAttribute('open');
  await expect(about.locator('[data-summary]')).toBeHidden();
  await about.locator('summary').click();
  await expect(about.locator('[data-summary]')).toBeVisible();
  await page.locator('#dlg [data-summary]').click();
  await expect(page.locator('#dlg .about p')).toHaveText(['Album context.', 'Listening details.']);
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud.');
  expect(JSON.stringify(saved.EXTRA.summaries)).toContain('Listening details.');
  await expect(page.locator('#dlg .about')).toHaveAttribute('open');
  await expect(page.locator('#dlg .about p').first()).toBeVisible();
  await page.locator('#dlg .about summary').click();
  await expect(page.locator('#dlg .about p').first()).toBeHidden();
  await page.locator('#dlg .x').click();
  await page.reload();
  await page.locator('#out .tile').click();
  await expect(page.locator('#dlg .about')).not.toHaveAttribute('open');
  await expect(page.locator('#dlg .about')).toContainText('Listening details.');
  expect(summaryCalls).toBe(1);
  expect(summaryRequest.recordingYears).toEqual({ start: 1958, end: 1959, status: 'verified', source: 'https://example.org/source' });
  expect(summaryRequest.personnel).toContainEqual({ name: 'Cloud Test Artist', role: 'piano' });
  expect(summaryRequest.collectionGenre).toBe('Jazz');
  expect(summaryRequest.composer).toBe('Cloud composer');
  expect(summaryRequest.tracks).toContain('Cloud track');
  expect(summaryRequest.styles).toContain('Modal');
  failSummary = true;
  await page.locator('#dlg .about summary').click();
  await page.locator('#dlg [data-summary]').click();
  await expect(page.locator('#dlg .about')).toContainText('Your previous summary has been kept.');
  await expect(page.locator('#dlg .about p').first()).toHaveText('Album context.');
});

test('CD recording years persist and update the artist timeline', async ({ page }) => {
  const payload = collectionPayload();
  payload.CSV = 'Artist,Title,release_id,Format,CollectionFolder,Released,Recording Date Status\n' +
    'CD Timeline Artist,CD Album,777101,CD,Jazz,2020,unknown\n' +
    'CD Timeline Artist,Vinyl Album,777102,LP,Jazz,2021,unknown\n';
  payload.EXTRA = { credits: {}, summaries: {}, bios: {}, dgArtists: {} };
  payload.COVERS = {}; payload.PORTRAITS = {};
  await seedOwner(page);
  await mockCloud(page, { owner: true, payload, onSave: value => Object.assign(payload, value) });
  await page.goto('/hosted.html');
  await page.locator('#vcd').click();
  await page.locator('#out .cd-item').filter({ hasText: 'CD Album' }).click();
  const details = page.getByRole('dialog', { name: 'CD details' });
  await details.locator('.recording-fold summary').click();
  await details.locator('#recording-year').fill('1962');
  await details.getByRole('button', { name: 'Save recording year' }).click();
  await expect(details.locator('[data-recorded]')).toHaveText('1962');
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud.');
  await page.reload();
  await page.locator('#out .cd-item').filter({ hasText: 'CD Album' }).click();
  await expect(details.locator('[data-recorded]')).toHaveText('1962');
  await details.locator('[data-artist]').first().click();
  const timeline = page.locator('#artist-dlg .recording-timeline .ev');
  await expect(timeline.locator('.yr')).toHaveText(['1962', '—']);
  await expect(timeline.locator('.tlink')).toHaveText(['CD Album', 'Vinyl Album']);
  await timeline.locator('.tlink').first().click();
  await details.locator('.recording-fold summary').click();
  await details.getByRole('button', { name: 'Mark year unknown' }).click();
  await expect(details.locator('[data-recorded]')).toHaveCount(0);
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud.');
  await page.reload();
  await page.locator('#out .cd-item').filter({ hasText: 'CD Album' }).click();
  await expect(details.locator('[data-recorded]')).toHaveCount(0);
});

test('artist timeline orders recording years and keeps edition years on release cards', async ({ page }) => {
  const payload = collectionPayload();
  payload.CSV = 'Artist,Title,release_id,Format,Label,CollectionFolder,Released,Recording Year Start,Recording Year End,Recording Date Status\n' +
    'Timeline Artist,Later Recording,777011,LP + CD,Label A,Jazz,2001,1964,1965,user\n' +
    'Timeline Artist,Unknown Recording,777012,CD,,Jazz,1990,,,unknown\n' +
    'Timeline Artist,Earlier Recording,777013,LP,Label B,Jazz,2020,1958,1958,user\n' +
    'Other Artist,Guest Appearance,777014,LP,Label C,Jazz,2022,1960,1960,user\n';
  payload.EXTRA = { credits: { '777014': { pers: [{ n: 'Timeline Artist', r: 'piano' }, { n: 'Guest Only', r: 'bass' }] } }, summaries: {}, bios: {}, dgArtists: {} };
  payload.COVERS = {}; payload.PORTRAITS = {};
  await mockCloud(page, { payload });
  await page.goto('/hosted.html');
  await page.locator('#out .tile').filter({ hasText: 'Earlier Recording' }).click();
  await page.locator('#dlg [data-artist]').first().click();
  const timeline = page.locator('#artist-dlg .recording-timeline .ev');
  await expect(timeline.locator('.yr')).toHaveText(['1958', '1964–1965', '—']);
  await expect(timeline.locator('.tlink')).toHaveText(['Earlier Recording', 'Later Recording', 'Unknown Recording']);
  await expect(timeline.locator('.what')).toHaveText(['Earlier Recording · Label B', 'Later Recording · Label A (CD)', 'Unknown Recording (CD)']);
  const guest = page.locator('#artist-dlg .a-work').filter({ hasText: 'Guest Appearance' });
  await expect(guest).toBeVisible();
  await expect(guest.locator('xpath=../..').locator('h3')).toHaveText('Also appears on');
  await expect(page.locator('#artist-dlg')).toContainText('Recording years');
  await expect(page.locator('#artist-dlg .a-work').filter({ hasText: 'Earlier Recording' })).toContainText('2020');
  await guest.click();
  await page.locator('#dlg summary').filter({ hasText: 'Credits & tracks' }).click();
  await page.locator('#dlg .credits button[data-artist]').filter({ hasText: 'Guest Only' }).click();
  await expect(page.locator('#artist-dlg .recording-timeline')).toHaveCount(0);
  await expect(page.locator('#artist-dlg .a-work').filter({ hasText: 'Guest Appearance' })).toBeVisible();
});

test('hosted shell loads only the current Supabase collection', async ({ page }) => {
  await seedLegacyData(page);
  await mockCloud(page);
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Cloud collection loaded.');
  await expect(page.locator('#out .tile')).toHaveCount(1);
  await expect(page.locator('#out')).toContainText('Cloud Test Album');
  await expect(page.locator('#out')).not.toContainText('Stale Local Album');
  await page.locator('#out .tile').scrollIntoViewIfNeeded();
  await expect(page.locator('#out .tile img')).toHaveAttribute('src', IMAGE);
  await expect(page.locator('.record-shop-shelf svg')).toBeVisible();
});

test('records and filters work before artwork finishes, without eagerly fetching portraits', async ({ page }) => {
  let releaseArtwork;
  const gate = new Promise(resolve => { releaseArtwork = resolve; });
  const requests = [];
  await mockCloud(page, { assetGate: () => gate, onAssets: hashes => requests.push(...hashes) });
  try {
    await page.goto('/hosted.html');
    await expect(page.locator('#out')).toContainText('Cloud Test Album');
    await expect(page.locator('#loading-skeleton')).toBeHidden();
    await page.locator('#out .tile').scrollIntoViewIfNeeded();
    await expect(page.locator('#artwork-status')).toContainText('Loading artwork');
    await page.locator('#q').fill('no-match');
    await expect(page.locator('#out .tile')).toHaveCount(0);
    await page.locator('#q').fill('');
    await expect(page.locator('#out .tile')).toHaveCount(1);
    await page.locator('#out .tile').scrollIntoViewIfNeeded();
    expect(requests).toContain(HASH);
    expect(requests).not.toContain(PORTRAIT_HASH);
    releaseArtwork();
    await expect(page.locator('#out .tile img')).toHaveAttribute('src', IMAGE);
  } finally { releaseArtwork(); }
});

test('Artists view includes primary record and CD artists, not guest-only credits', async ({ page }) => {
  const payload = collectionPayload(), requests = [];
  payload.CSV = 'Artist,Title,release_id,Format,CollectionFolder\n' +
    'Cloud Test Artist,Cloud Vinyl,999123,LP,Jazz\n' +
    'CD Only Artist,Cloud CD,999124,CD,Jazz\n' +
    'CD Only Artist,Another CD,999125,CD,Jazz\n' +
    'Shared Musician,Own CD,999126,CD,Jazz\n';
  payload.EXTRA.credits['999123'].pers.push(
    { n: 'Guest Musician', r: 'saxophone' },
    { n: 'Shared Musician', r: 'piano' }
  );
  await mockCloud(page, { payload, onAssets: hashes => requests.push(...hashes) });
  await page.goto('/hosted.html#view=artists');
  await expect(page.locator('#cloud-status')).toContainText('Cloud collection loaded.');
  await expect(page.locator('#vartists')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#artists-view-grid .artists-view-card')).toHaveCount(3);
  await expect(page.locator('#artists-view-total')).toHaveText('3 artists');
  await expect(page.locator('#artists-view-grid')).toContainText('Cloud Test Artist');
  await expect(page.locator('#artists-view-grid')).toContainText('CD Only Artist');
  await expect(page.locator('#artists-view-grid')).toContainText('Shared Musician');
  await expect(page.locator('#artists-view-grid')).not.toContainText('Guest Musician');
  await page.locator('#artists-view-sort').selectOption('count');
  await expect(page.locator('.artists-view-card').first().locator('.artists-view-name')).toHaveText('CD Only Artist');
  const cloudArtist = page.locator('.artists-view-card').filter({ hasText: 'Cloud Test Artist' });
  await cloudArtist.scrollIntoViewIfNeeded();
  await expect(cloudArtist.locator('img')).toHaveAttribute('src', IMAGE);
  expect(requests).toContain(PORTRAIT_HASH);
  await page.locator('#artists-view-search').fill('Guest Musician');
  await expect(page.locator('.artists-view-card')).toHaveCount(0);
  await expect(page.locator('.artists-view-empty')).toBeVisible();
  await page.locator('#vgrid').click();
  await page.locator('#out .tile').filter({ hasText: 'Cloud Vinyl' }).click();
  await page.locator('#dlg summary').filter({ hasText: 'Credits & tracks' }).click();
  await page.locator('#dlg .credits button[data-artist]').filter({ hasText: 'Guest Musician' }).click();
  await expect(page.locator('#artist-dlg h2')).toHaveText('Guest Musician');
});

test('artist credits split collaborations and combine verified name variations', async ({ page }) => {
  const payload = collectionPayload();
  let saved;
  payload.CSV = 'Artist,Title,release_id,Format,CollectionFolder\n' +
    'Beethoven,Short credit,810001,CD,Classical\n' +
    'Ludwig van Beethoven,Full credit,810002,LP,Classical\n' +
    'Berliner Philharmoniker • Herbert von Karajan,Orchestra credit,810003,CD,Classical\n' +
    'Bernstein Conducts Stravinsky,Conductor credit,810004,LP,Classical\n' +
    'Simon & Garfunkel,Group credit,810005,LP,Rock\n' +
    'Sally Beethoven,Unrelated artist,810006,LP,Rock\n' +
    'Berliner Philharmoniker · Herbert von Karajan,Other separator,810007,LP,Classical\n' +
    'AC·DC,Unspaced name,810008,LP,Rock\n';
  const composer = { id: 1001, name: 'Ludwig van Beethoven', anv: 'Beethoven' };
  const fullComposer = { id: 1001, name: 'Ludwig van Beethoven', anv: '' };
  const orchestra = { id: 1002, name: 'Berliner Philharmoniker', anv: '' };
  const conductor = { id: 1003, name: 'Herbert von Karajan', anv: '' };
  payload.EXTRA = {
    credits: { '810003': { pers: [{ n: 'Beethoven', r: 'Composer' }] } },
    artistCredits: {
      '810001': { artists: [composer], people: [composer] },
      '810002': { artists: [fullComposer], people: [fullComposer] },
      '810003': { artists: [orchestra, conductor], people: [orchestra, conductor, composer] },
      '810007': { artists: [orchestra, conductor], people: [orchestra, conductor] }
    }
  };
  payload.COVERS = {};
  payload.PORTRAITS = { beethoven: PORTRAIT_HASH };
  await seedOwner(page);
  await mockCloud(page, { owner: true, payload, onSave: value => { saved = value; Object.assign(payload, value); } });
  await page.goto('/hosted.html#view=artists');
  await expect(page.locator('#cloud-status')).toContainText('Cloud collection loaded.');
  await expect(page.locator('#artists-view-total')).toHaveText('8 artists');
  const cards = page.locator('#artists-view-grid .artists-view-card');
  await expect(cards.locator('.artists-view-name')).toHaveText([
    'AC·DC', 'Berliner Philharmoniker', 'Bernstein', 'Herbert von Karajan', 'Ludwig van Beethoven',
    'Sally Beethoven', 'Simon & Garfunkel', 'Stravinsky'
  ]);
  const beethoven = cards.filter({ hasText: 'Ludwig van Beethoven' });
  await expect(beethoven.locator('img')).toHaveAttribute('src', IMAGE);
  await beethoven.click();
  await expect(page.locator('#artist-dlg h2')).toHaveText('Ludwig van Beethoven');
  await expect(page.locator('#artist-dlg')).toContainText('Short credit');
  await expect(page.locator('#artist-dlg')).toContainText('Full credit');
  await expect(page.locator('#artist-dlg')).toContainText('Orchestra credit');
  await page.locator('#artist-dlg [data-show-artist]').click();
  await expect(page.locator('#out .tile')).toHaveCount(1);
  await expect(page.locator('#out .tile')).toContainText('Full credit');
  await page.locator('#vcd').click();
  await expect(page.locator('#out .cd-item')).toHaveCount(2);
  await page.locator('#out .cd-item').filter({ hasText: 'Orchestra credit' }).click();
  await expect(page.locator('#dlg')).toContainText('Berliner Philharmoniker • Herbert von Karajan');
  await page.getByRole('textbox', { name: 'Comments', exact: true }).fill('Preserve original credits');
  await expect.poll(() => saved && saved.CSV).toContain('Preserve original credits');
  expect(saved.CSV).toContain('Berliner Philharmoniker • Herbert von Karajan');
  expect(saved.CSV).toContain('Bernstein Conducts Stravinsky');
  expect(saved.CSV).toContain('Beethoven,Short credit');
  await page.locator('#dlg .x').click();
  await page.goto('/hosted.html#view=cd&artist=Beethoven');
  await expect(page.locator('#out .cd-item')).toHaveCount(2);
});

test('owner artist scan verifies names and collaborations, saves progress and retries failures', async ({ page }, testInfo) => {
  const payload = collectionPayload(), requests = [];
  let saved, fixInvalid = false;
  payload.CSV = 'Artist,Title,release_id,Format\n' +
    'Example,Short,810101,LP\n' +
    'Walter Example,Full,810102,LP\n' +
    'Artist One & Artist Two,Collaboration,810103,LP\n' +
    'Duo & Partner,Band,810104,LP\n';
  payload.EXTRA = {}; payload.COVERS = {}; payload.PORTRAITS = {};
  const people = {
    '810101': [{ id: 501, name: 'Walter Example', anv: 'Example' }],
    '810102': [{ id: 501, name: 'Walter Example' }],
    '810103': [{ id: 502, name: 'Artist One' }, { id: 503, name: 'Artist Two' }],
    '810104': [{ id: 504, name: 'Duo & Partner' }]
  };
  await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
  await seedOwner(page);
  await mockCloud(page, { owner: true, payload, onSave: value => { saved = value; Object.assign(payload, value); } });
  await mockCdDiscogs(page, { release: async id => {
    requests.push(id);
    return {
      id: Number(id), title: 'Release', artists: id === '810104' && !fixInvalid ? [{ name: 'Duo & Partner' }] : people[id],
      tracklist: [], extraartists: [], identifiers: [], labels: []
    };
  } });
  await page.goto('/hosted.html#view=artists');
  await expect(page.locator('#artists-view-grid')).toContainText('Example');
  await expect(page.locator('#artists-view-grid')).toContainText('Artist One & Artist Two');
  expect(requests).toEqual([]);
  await openReleaseInformation(page);
  await page.locator('#details-artists').check();
  await expect(page.locator('#details-count')).toContainText('4 releases');
  await page.locator('#details-start').click();
  await expect(page.locator('#details-status')).toContainText('Finished.', { timeout: 30000 });
  await expect(page.locator('#details-log')).toContainText('incomplete primary artist identities');
  await expect.poll(() => saved && saved.EXTRA.artistCredits && Object.keys(saved.EXTRA.artistCredits).length).toBe(3);
  expect(saved.EXTRA.artistCredits['810104']).toBeUndefined();
  await expect(page.locator('#details-count')).toContainText('4 of 4');
  fixInvalid = true;
  await page.locator('#details-start').click();
  await expect(page.locator('#details-status')).toContainText('Finished.', { timeout: 30000 });
  await expect.poll(() => saved && saved.EXTRA.artistCredits && saved.EXTRA.artistCredits['810104']).toBeTruthy();
  expect(requests.filter(id => id === '810101')).toHaveLength(1);
  expect(requests.filter(id => id === '810104')).toHaveLength(2);
  await page.locator('#details-close').click();
  await expect(page.locator('#artists-view-total')).toHaveText('4 artists');
  const names = page.locator('#artists-view-grid .artists-view-name');
  await expect(names).toHaveText(['Artist One', 'Artist Two', 'Duo & Partner', 'Walter Example']);
  await page.reload();
  await expect(names).toHaveText(['Artist One', 'Artist Two', 'Duo & Partner', 'Walter Example']);
  await page.getByRole('button', { name: 'Walter Example', exact: true }).click();
  await expect(page.locator('#artist-dlg')).toContainText('Short');
  await expect(page.locator('#artist-dlg')).toContainText('Full');
  await page.locator('#artist-dlg .x').click();
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud.');
  await page.locator('#collection-tools > summary').click();
  const downloaded = page.waitForEvent('download');
  await page.locator('#save-html-to-btn').click();
  const backupPath = testInfo.outputPath('artist-identities-backup.html');
  await (await downloaded).saveAs(backupPath);
  await page.goto(pathToFileURL(backupPath).href);
  await page.locator('#vartists').click();
  await expect(page.locator('#artists-view-grid .artists-view-name')).toHaveText([
    'Artist One', 'Artist Two', 'Duo & Partner', 'Walter Example'
  ]);
});

test('ambiguous Discogs name variations are not merged', async ({ page }) => {
  const payload = collectionPayload();
  const first = { id: 11, name: 'Alex Example', anv: 'Example' };
  const second = { id: 12, name: 'Blair Example', anv: 'Example' };
  payload.CSV = 'Artist,Title,release_id,Format\nExample,Verified,810201,LP\nAlex Example,First,810202,LP\nBlair Example,Second,810203,LP\nExample,Unverified,810204,LP\n';
  payload.EXTRA = { artistCredits: {
    '810201': { artists: [first], people: [first] },
    '810202': { artists: [first], people: [first] },
    '810203': { artists: [second], people: [second] }
  } };
  payload.COVERS = {}; payload.PORTRAITS = {};
  await mockCloud(page, { payload });
  await page.goto('/hosted.html#view=artists');
  await expect(page.locator('#artists-view-grid .artists-view-name')).toHaveText(['Alex Example', 'Blair Example', 'Example']);
  await page.getByRole('button', { name: 'Example', exact: true }).click();
  await expect(page.locator('#artist-dlg')).toContainText('Unverified');
  await expect(page.locator('#artist-dlg')).not.toContainText('Verified');
});

test('partially scanned artists keep their releases together across spotlights, filters and reloads', async ({ page }) => {
  const payload = collectionPayload();
  const artist = { id: 41, name: 'Chick Corea', anv: '' };
  payload.CSV = 'Artist,Title,release_id,Format\nChick Corea,"Now He Sings, Now He Sobs",810501,LP\nChick Corea,The Mad Hatter,810502,LP\n';
  payload.EXTRA = { artistCredits: { '810501': { artists: [artist], people: [artist] } } };
  payload.COVERS = {}; payload.PORTRAITS = { 'chick corea': PORTRAIT_HASH };
  await mockCloud(page, { payload });
  await page.goto('/hosted.html#view=artists');
  const cards = page.locator('#artists-view-grid .artists-view-card');
  await expect(cards).toHaveCount(1);
  await expect(cards.locator('.artists-view-name')).toHaveText('Chick Corea');
  await expect(cards.locator('img')).toHaveAttribute('src', IMAGE);
  await cards.click();
  await expect(page.locator('#artist-dlg')).toContainText('Now He Sings, Now He Sobs');
  await expect(page.locator('#artist-dlg')).toContainText('The Mad Hatter');
  await page.locator('#artist-dlg [data-show-artist]').click();
  await expect(page.locator('#out .tile')).toHaveCount(2);
  await expect(page).toHaveURL(/artist=discogs%3A41/);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('fs-state-v4') || '{}').view)).toBe('grid');
  await page.reload();
  await expect(page.locator('#out .tile')).toHaveCount(2);
  await page.goto('/hosted.html#view=grid&artist=Chick%20Corea');
  await expect(page.locator('#out .tile')).toHaveCount(2);
});

test('artists with identical Discogs names remain distinct when their IDs differ', async ({ page }) => {
  const payload = collectionPayload();
  const one = { id: 31, name: 'Same Name', anv: '' }, two = { id: 32, name: 'Same Name', anv: '' };
  payload.CSV = 'Artist,Title,release_id,Format\nSame Name,First,810401,LP\nSame Name,Second,810402,LP\n';
  payload.EXTRA = { artistCredits: {
    '810401': { artists: [one], people: [one] },
    '810402': { artists: [two], people: [two] }
  } };
  payload.COVERS = {}; payload.PORTRAITS = { 'discogs:31': HASH, 'discogs:32': PORTRAIT_HASH };
  await mockCloud(page, { payload });
  await page.goto('/hosted.html#view=artists');
  const cards = page.locator('#artists-view-grid .artists-view-card');
  await expect(cards).toHaveCount(2);
  await expect(cards.first().locator('img')).toHaveAttribute('src', IMAGE);
  await expect(cards.last().locator('img')).toHaveAttribute('src', IMAGE);
  await cards.first().click();
  await expect(page.locator('#artist-dlg')).toContainText('First');
  await expect(page.locator('#artist-dlg')).not.toContainText('Second');
  await page.locator('#artist-dlg [data-show-artist]').click();
  await expect(page.locator('#out .tile')).toHaveCount(1);
  await expect(page).toHaveURL(/artist=discogs%3A31/);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('fs-state-v4') || '{}').view)).toBe('grid');
  await page.reload();
  await expect(page.locator('#out .tile')).toHaveCount(1);
});

test('comma-containing groups stay whole unless individual artists are verified', async ({ page }) => {
  const payload = collectionPayload();
  const group = [{ id: 21, name: 'Group A, Group B & Group C', anv: '' }];
  const collaboration = [
    { id: 22, name: 'Name A', anv: '' }, { id: 23, name: 'Name B', anv: '' }, { id: 24, name: 'Name C', anv: '' }
  ];
  payload.CSV = 'Artist,Title,release_id,Format\n' +
    '\"Group A, Group B & Group C\",Group,810301,LP\n' +
    '\"Name A, Name B & Name C\",Collaboration,810302,LP\n' +
    '\"Unknown A, Unknown B & Unknown C\",Unverified,810303,LP\n';
  payload.EXTRA = { artistCredits: {
    '810301': { artists: group, people: group },
    '810302': { artists: collaboration, people: collaboration }
  } };
  payload.COVERS = {}; payload.PORTRAITS = {};
  await mockCloud(page, { payload });
  await page.goto('/hosted.html#view=artists');
  await expect(page.locator('#artists-view-grid .artists-view-name')).toHaveText([
    'Group A, Group B & Group C', 'Name A', 'Name B', 'Name C', 'Unknown A, Unknown B & Unknown C'
  ]);
});

test('artist spotlight combines Wikipedia and Discogs bios with source links and cloud persistence', async ({ page }, testInfo) => {
  const payload = {
    CSV: 'Artist,Title,release_id,Format,CollectionFolder\nTest Artist,Test Album,999123,LP,Jazz\n',
    META: { bakedAt: '2026-01-01T00:00:00.000Z' },
    EXTRA: { credits: {}, summaries: {}, bios: {}, dgArtists: {} },
    COVERS: {}, PORTRAITS: {}
  };
  const requests = [];
  let saved;
  await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
  await seedOwner(page);
  await mockCloud(page, { owner: true, payload, onSave: value => { saved = value; Object.assign(payload, value); } });
  await page.route('**/.netlify/functions/discogs?**', async route => {
    const params = new URL(route.request().url()).searchParams;
    if(!params.has('status')) requests.push(params.toString());
    let body;
    if(params.has('status')) body = {discogsToken:true};
    else if(params.has('id')) body = {
      id:Number(params.get('id')), artists:[{id:5566,name:'Test Artist'}], tracklist:[], extraartists:[]
    };
    else if(params.get('artist') === '5566') body = {
      id:5566,name:'Test Artist',profile:'[a=Test Artist]\\nDiscogs profile with label and release notes.'
    };
    else body = {};
    await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(body)});
  });
  await page.route('https://en.wikipedia.org/w/api.php**', async route => {
    const url = new URL(route.request().url());
    expect(url.searchParams.get('action')).toBe('query');
    await route.fulfill({json:{query:{pages:[{
      pageid:123,title:'Test Artist',description:'American jazz musician',
      extract:'Test Artist is an American jazz musician. Their Wikipedia biography is independently sourced.'
    }]}}});
  });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await page.locator('#vartists').click();
  await page.locator('.artists-view-card').click();
  const spotlight = page.locator('#artist-dlg');
  await expect(spotlight.locator('.bio-sources')).toContainText('Their Wikipedia biography is independently sourced.');
  await expect(spotlight.locator('.bio-sources')).toContainText('Discogs profile with label and release notes.');
  const attribution = spotlight.locator('.bio-attribution').filter({ hasText:'Wikipedia: Test Artist' });
  await expect(attribution.locator('a').first()).toBeHidden();
  await attribution.locator('summary').click();
  await expect(attribution.locator('a').first()).toBeVisible();
  await attribution.locator('summary').click();
  await expect(attribution.locator('a').first()).toBeHidden();
  await expect(spotlight.locator('.bio-sources a', {hasText:'Wikipedia: Test Artist'})).toHaveAttribute('href','https://en.wikipedia.org/wiki/Test_Artist');
  await expect(spotlight.locator('.bio-sources a', {hasText:'page history'})).toHaveAttribute('href','https://en.wikipedia.org/wiki/Test_Artist?action=history');
  await expect(spotlight.locator('.bio-sources a', {hasText:'CC BY-SA 4.0'})).toHaveAttribute('href','https://creativecommons.org/licenses/by-sa/4.0/');
  await expect(spotlight.locator('.bio-sources a', {hasText:'Discogs profile'})).toHaveAttribute('href','https://www.discogs.com/artist/5566');
  await expect.poll(() => saved && saved.EXTRA.wikiBios && saved.EXTRA.wikiBios['test artist']).toBeTruthy();
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud.');
  expect(saved.EXTRA.bios['test artist'].text).toContain('Discogs profile with label');
  expect(saved.EXTRA.wikiBios['test artist'].src).toBe('wikipedia');
  expect(requests.some(value => value === 'id=999123')).toBe(true);
  expect(requests.some(value => value === 'artist=5566')).toBe(true);
  const requestCount = requests.length;
  await page.reload();
  await page.locator('#vartists').click();
  await page.locator('.artists-view-card').click();
  await expect(page.locator('#artist-dlg .bio-sources')).toContainText('Wikipedia biography is independently sourced.');
  await expect(page.locator('#artist-dlg .bio-sources')).toContainText('Discogs profile with label and release notes.');
  expect(requests).toHaveLength(requestCount);
  await page.locator('#artist-dlg .x').click();
  await page.locator('#collection-tools > summary').click();
  const downloaded=page.waitForEvent('download');
  await page.locator('#save-html-to-btn').click();
  const backupPath=testInfo.outputPath('artist-bios-backup.html');
  await (await downloaded).saveAs(backupPath);
  const backup=readFileSync(backupPath,'utf8');
  const marker='/*<DATA:EXTRA>*/var EXTRA=';
  const backupExtra=JSON.parse(backup.slice(backup.indexOf(marker)+marker.length,backup.indexOf(';/*</DATA:EXTRA>*/')));
  expect(backupExtra.wikiBios['test artist'].text).toContain('independently sourced');
  expect(backupExtra.bios['test artist'].text).toContain('Discogs profile with label');
  await page.goto(pathToFileURL(backupPath).href);
  await page.locator('#vartists').click();
  await page.locator('.artists-view-card').click();
  await expect(page.locator('#artist-dlg .bio-sources')).toContainText('Wikipedia biography is independently sourced.');
  await expect(page.locator('#artist-dlg .bio-sources')).toContainText('Discogs profile with label and release notes.');
});

test('Wikipedia biography matches a group only when its leader is mentioned', async ({ page }) => {
  const payload = {
    CSV: 'Artist,Title,release_id,Format\nArt Blakey & The Jazz Messengers,Album,999123,LP\nAnother Artist,Other,999124,LP\n',
    META: { bakedAt:'2026-01-01T00:00:00.000Z' },
    EXTRA: {
      credits:{}, summaries:{},
      bios:{'art blakey & the jazz messengers':{text:'',missing:true},'another artist':{text:'',missing:true}},
      wikiBios:{'art blakey & the jazz messengers':{missing:true,checkedAt:'2026-01-01T00:00:00.000Z'}},
      dgArtists:{}
    },
    COVERS:{}, PORTRAITS:{}
  };
  let saved;
  const queries = [];
  await seedOwner(page);
  await mockCloud(page,{owner:true,payload,onSave:value=>{ saved=value; Object.assign(payload,value); }});
  await page.route('https://en.wikipedia.org/w/api.php**',async route=>{
    const params = new URL(route.request().url()).searchParams;
    queries.push(params.get('titles') || params.get('gsrsearch'));
    await route.fulfill({json:{query:{pages:[{
      title:'The Jazz Messengers',description:'American jazz band',
      extract:'The Jazz Messengers were a jazz group led by Art Blakey.'
    }]}}});
  });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await page.locator('#vartists').click();
  await page.locator('.artists-view-card').filter({hasText:'Art Blakey & The Jazz Messengers'}).click();
  const spotlight = page.locator('#artist-dlg');
  await expect(spotlight.locator('.bio-sources')).toContainText('The Jazz Messengers were a jazz group led by Art Blakey.');
  await expect(spotlight.locator('.bio-sources a',{hasText:'Wikipedia: The Jazz Messengers'}))
    .toHaveAttribute('href','https://en.wikipedia.org/wiki/The_Jazz_Messengers');
  await expect.poll(()=>saved && saved.EXTRA.wikiBios['art blakey & the jazz messengers'].title).toBe('The Jazz Messengers');
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud.');
  expect(queries[0]).toContain('The Jazz Messengers');
  await spotlight.locator('.x').click();
  await page.locator('.artists-view-card').filter({hasText:'Another Artist'}).click();
  await expect(spotlight.locator('.bio-sources')).toContainText('No public biographies were available');
  await expect(spotlight.locator('.bio-sources')).not.toContainText('The Jazz Messengers were a jazz group');
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud.');
  const queryCount = queries.length;
  await page.reload();
  await page.locator('#vartists').click();
  await page.locator('.artists-view-card').filter({hasText:'Art Blakey & The Jazz Messengers'}).click();
  await expect(spotlight.locator('.bio-sources')).toContainText('The Jazz Messengers were a jazz group led by Art Blakey.');
  expect(queries).toHaveLength(queryCount);
});

test('artist spotlight keeps Discogs bio when Wikipedia fails and lets the user retry', async ({ page }) => {
  const payload = {
    CSV: 'Artist,Title,release_id,Format\nRetry Artist,Test Album,999123,LP\n',
    META: { bakedAt: '2026-01-01T00:00:00.000Z' },
    EXTRA: { credits: {}, summaries: {}, bios: {}, wikiBios: {}, dgArtists: { 'retry artist':5566 } },
    COVERS: {}, PORTRAITS: {}
  };
  let wikiCalls = 0;
  await seedOwner(page);
  await mockCloud(page,{payload,owner:true});
  await page.route('**/.netlify/functions/discogs?**',async route=>{
    const params=new URL(route.request().url()).searchParams;
    const body=params.has('status')?{discogsToken:true}:{id:5566,name:'Retry Artist',profile:'Discogs profile remains available.'};
    await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(body)});
  });
  await page.route('https://en.wikipedia.org/w/api.php**',async route=>{
    wikiCalls++;
    if(wikiCalls===1) return route.fulfill({status:503,body:'Unavailable'});
    await route.fulfill({json:{query:{pages:[{
      pageid:456,title:'Retry Artist',description:'jazz musician',
      extract:'Wikipedia profile loaded after retry.'
    }]}}});
  });
  await page.goto('/hosted.html');
  await page.locator('#vartists').click();
  await page.locator('.artists-view-card').click();
  const spotlight=page.locator('#artist-dlg');
  await expect(spotlight.locator('.bio-sources')).toContainText('Discogs profile remains available.');
  await expect(spotlight.locator('.bio-sources')).toContainText('Could not load Wikipedia: HTTP 503');
  await expect(spotlight.locator('[data-fetch-bio]')).toHaveText('Refresh bio');
  await spotlight.locator('[data-fetch-bio]').click();
  await expect(spotlight.locator('.bio-sources')).toContainText('Wikipedia profile loaded after retry.');
  await expect(spotlight.locator('.bio-sources')).toContainText('Discogs profile remains available.');
  expect(wikiCalls).toBe(2);
});

test('refresh bio updates both saved sources and preserves previous text if either source is unavailable', async ({ page }) => {
  const payload = {
    CSV: 'Artist,Title,release_id,Format\nRefresh Artist,Album,999123,LP\n',
    META: { bakedAt:'2026-01-01T00:00:00.000Z' },
    EXTRA: {
      credits:{}, summaries:{},
      bios:{'refresh artist':{text:'Original Discogs bio',id:5566,src:'discogs'}},
      wikiBios:{'refresh artist':{text:'Original Wikipedia bio',title:'Refresh Artist',url:'https://en.wikipedia.org/wiki/Refresh_Artist',src:'wikipedia'}},
      dgArtists:{'refresh artist':5566}
    },
    COVERS:{}, PORTRAITS:{}
  };
  let saved, unavailable = false, wikiCalls = 0, discogsCalls = 0;
  await seedOwner(page);
  await mockCloud(page,{owner:true,payload,onSave:value=>{ saved=value; Object.assign(payload,value); }});
  await page.route('https://en.wikipedia.org/w/api.php**',async route=>{
    wikiCalls++;
    if(unavailable) return route.fulfill({status:503,body:'Unavailable'});
    await route.fulfill({json:{query:{pages:[{title:'Refresh Artist',description:'jazz musician',extract:'Updated Wikipedia bio'}]}}});
  });
  await page.route('**/.netlify/functions/discogs?**',async route=>{
    const params=new URL(route.request().url()).searchParams;
    if(params.has('status')) return route.fulfill({json:{discogsToken:true}});
    discogsCalls++;
    await route.fulfill({json:{id:5566,name:'Refresh Artist',profile:unavailable?'':'Updated Discogs bio'}});
  });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
  await page.locator('#vartists').click();
  await page.locator('.artists-view-card').click();
  const spotlight=page.locator('#artist-dlg');
  await expect(spotlight.locator('.bio-sources')).toContainText('Original Wikipedia bio');
  await expect(spotlight.locator('.bio-sources')).toContainText('Original Discogs bio');
  await spotlight.getByRole('button',{name:'Refresh bio'}).click();
  await expect(spotlight.locator('.bio-sources')).toContainText('Updated Wikipedia bio');
  await expect(spotlight.locator('.bio-sources')).toContainText('Updated Discogs bio');
  await expect.poll(()=>saved && saved.EXTRA.bios['refresh artist'].text).toBe('Updated Discogs bio');
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud.');
  expect(saved.EXTRA.wikiBios['refresh artist'].text).toBe('Updated Wikipedia bio');
  unavailable = true;
  await spotlight.getByRole('button',{name:'Refresh bio'}).click();
  await expect(spotlight.locator('.bio-sources')).toContainText('Could not load Wikipedia');
  await expect(spotlight.locator('.bio-sources')).toContainText('No profile available. Previous text was kept.');
  await expect(spotlight.locator('.bio-sources')).toContainText('Updated Wikipedia bio');
  await expect(spotlight.locator('.bio-sources')).toContainText('Updated Discogs bio');
  expect(wikiCalls).toBe(2);
  expect(discogsCalls).toBe(2);
  await page.reload();
  await page.locator('#vartists').click();
  await page.locator('.artists-view-card').click();
  await expect(spotlight.locator('.bio-sources')).toContainText('Updated Wikipedia bio');
  await expect(spotlight.locator('.bio-sources')).toContainText('Updated Discogs bio');
});

test('read-only visitors cannot refresh saved biographies', async ({ page }) => {
  await mockCloud(page, { owner: false });
  await page.route('https://en.wikipedia.org/w/api.php**',route=>route.fulfill({json:{query:{pages:[{
    title:'Cloud Test Artist',description:'jazz musician',extract:'Existing Wikipedia bio'
  }]}}}));
  await page.goto('/hosted.html');
  await expect(page.locator('#collection-login')).toBeVisible();
  await expect(page.locator('#vartists')).toBeHidden();
  await expect(page.locator('#artist-dlg [data-fetch-bio]')).toHaveCount(0);
});

test('collection totals omit composers while retaining composer credits', async ({ page }) => {
  const payload = collectionPayload();
  payload.CSV = 'Artist,Title,release_id,Format,Label\n' +
    'Lead Featuring Guest One,First,15928051,LP,Contemporary\n' +
    'Guest One,Solo,999201,CD,Contemporary Records\n' +
    'Other feat. Guest Only,Second,999202,LP,Mack Avenue\n' +
    'Lead Two,Third,999203,LP,Mack Avenue Records\n' +
    'Lead Two,Fourth,999204,LP,Sony Music\n' +
    'Lead Two,Fifth,999205,LP,Columbia\n';
  payload.EXTRA = {
    credits: {
      '15928051': { comp: 'Writer Only, Lyricist Only', pers: [
        { n: 'Composer One', r: 'Composed By' }, { n: 'Writer Only', r: 'Written-By' },
        { n: 'Lyricist Only', r: 'Lyrics By' }
      ] },
      '999201': { comp: 'Unstructured Name', pers: [
        { n: 'Composer One', r: 'Composer' }, { n: 'Composer Two', r: 'Music By' }
      ] }
    }
  };
  payload.COVERS = {}; payload.PORTRAITS = {};
  await mockCloud(page, { payload });
  await page.goto('/hosted.html#view=artists');
  await expect(page.locator('#cloud-status')).toContainText('Cloud collection loaded.');
  await expect(page.locator('#stats')).toContainText('4 artists');
  await expect(page.locator('#stats')).not.toContainText('credited composers');
  await expect(page.locator('#stats')).toContainText('4 labels');
  await expect(page.locator('#artists-view-total')).toHaveText('4 artists');
  await expect(page.locator('#artists-view-grid')).toContainText('Guest One');
  await expect(page.locator('#artists-view-grid')).not.toContainText('Guest Only');
  await page.locator('#vlabels').click();
  await expect(page.locator('#labels-view-nav [data-letter="other"]')).toBeHidden();
  await page.locator('#vcd').click();
  await page.locator('#q').fill('Composer Two');
  await expect(page.locator('#count')).toContainText('Search: Composer Two');
  await expect(page.locator('#out .cd-item')).toHaveCount(0);
  await page.locator('#q').fill('Solo');
  await expect(page.locator('#out .cd-item')).toHaveCount(1);
  await page.locator('#out .cd-item').click();
  await expect(page.getByRole('dialog', { name: 'CD details' })).toContainText('Composer Two');
});

test('main labels use the first credit and corrections persist without changing original credits', async ({ page }) => {
  const payload = collectionPayload();
  payload.CSV = 'Artist,Title,release_id,Format,Label\n' +
    'Artist One,Paris,999301,LP,"Sam Records, INA"\n' +
    'Artist Two,Finlandia,999302,CD,"Analogue Productions, RCA Victor Red Seal"\n' +
    'Artist Three,Other,999303,LP,"Secondary Label, Sam Records"\n';
  payload.EXTRA = {}; payload.COVERS = {}; payload.PORTRAITS = {};
  await seedOwner(page);
  await mockCloud(page, { owner: true, payload, onSave: value => Object.assign(payload, value) });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Cloud collection loaded.');
  await expect(page.locator('#stats')).toContainText('3 labels');
  await page.locator('#out .tile').filter({ hasText: 'Other' }).click();
  const details = page.getByRole('dialog', { name: 'Record details' });
  await details.locator('.main-label-fold summary').click();
  await details.locator('#main-label').fill('Sam Records');
  await details.getByRole('button', { name: 'Save main label' }).click();
  await expect(page.locator('#stats')).toContainText('2 labels');
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud.');
  await page.reload();
  await page.locator('#out .tile').filter({ hasText: 'Other' }).click();
  await details.locator('summary').filter({ hasText: 'Release details' }).click();
  await expect(details.locator('.facts')).toContainText('Secondary Label, Sam Records');
  await expect(details.locator('.facts [data-label]')).toHaveText('Sam Records');
  await details.locator('.main-label-fold summary').click();
  await details.getByRole('button', { name: 'Use first listed label' }).click();
  await expect(page.locator('#stats')).toContainText('3 labels');
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud.');
  await page.reload();
  await page.locator('#out .tile').filter({ hasText: 'Other' }).click();
  await details.locator('summary').filter({ hasText: 'Release details' }).click();
  await expect(details.locator('.facts [data-label]')).toHaveText('Secondary Label');
  await expect(details.locator('.facts')).toContainText('Secondary Label, Sam Records');
  await details.locator('.x').click();
  await page.locator('#vcd').click();
  await page.locator('#out .cd-item').filter({ hasText: 'Finlandia' }).click();
  const cd = page.getByRole('dialog', { name: 'CD details' });
  await cd.locator('.main-label-fold summary').click();
  await cd.locator('#main-label').fill('Example Label, Inc.');
  await cd.getByRole('button', { name: 'Save main label' }).click();
  await expect(page.locator('#cloud-status')).toContainText('Saved to cloud.');
  await page.reload();
  await page.locator('#out .cd-item').filter({ hasText: 'Finlandia' }).click();
  await cd.locator('summary').filter({ hasText: 'Release details' }).click();
  await expect(cd.locator('.facts [data-label]')).toHaveText('Example Label, Inc.');
  await expect(cd.locator('.facts')).toContainText('Analogue Productions, RCA Victor Red Seal');
});

test('label timeline wraps long titles and artist credits without overlapping rows', async ({ page }) => {
  const payload = collectionPayload();
  payload.CSV = 'Artist,Title,release_id,Format,Label,Released\n' +
    'The Dave Brubeck Quartet,Time Out,999501,LP,Analogue Productions,2015\n' +
    '"The London Proms Symphony Orchestra, Sir Charles Mackerras",Finlandia - Music Of Grieg And Sibelius,999502,LP,Analogue Productions,2016\n' +
    'John Coltrane,Lush Life,999503,LP,Analogue Productions,2021\n';
  payload.EXTRA = {}; payload.COVERS = {}; payload.PORTRAITS = {};
  await mockCloud(page, { payload });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/hosted.html#view=labels');
  await page.locator('#labels-view-list button').click();
  const rows = page.locator('#artist-dlg .a-timeline .ev');
  await expect(rows).toHaveCount(3);
  for (const width of [320, 390, 600, 1000]) {
    await page.setViewportSize({ width, height: 844 });
    const layout = await rows.evaluateAll(elements => elements.map(row => {
      const box = row.getBoundingClientRect();
      const what = row.querySelector('.what');
      const content = what.getBoundingClientRect();
      const year = row.querySelector('.yr').getBoundingClientRect();
      return {
        top: box.top, bottom: box.bottom, left: content.left, right: content.right,
        yearTop: year.top, contentTop: content.top,
        width: what.clientWidth, scrollWidth: what.scrollWidth,
        buttons: Array.from(what.querySelectorAll('button')).map(button => {
          const rect = button.getBoundingClientRect();
          return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
        })
      };
    }));
    for (let i = 0; i < layout.length; i++) {
      const row = layout[i];
      expect(Math.abs(row.yearTop - row.contentTop)).toBeLessThan(8);
      expect(row.scrollWidth).toBeLessThanOrEqual(row.width);
      for (const button of row.buttons) {
        expect(button.top).toBeGreaterThanOrEqual(row.top - 1);
        expect(button.bottom).toBeLessThanOrEqual(row.bottom + 1);
        expect(button.left).toBeGreaterThanOrEqual(row.left - 1);
        expect(button.right).toBeLessThanOrEqual(row.right + 1);
      }
      if (i) expect(row.top).toBeGreaterThanOrEqual(layout[i - 1].bottom);
    }
  }
  await rows.nth(1).locator('.tlink').click();
  await expect(page.locator('#dlg')).toBeVisible();
  await expect(page.locator('#dlg')).toContainText('Finlandia - Music Of Grieg And Sibelius');
});

test('Labels view browses main labels across media and opens their spotlights', async ({ page }) => {
  const payload = collectionPayload();
  payload.CSV = 'Artist,Title,release_id,Format,Label\n' +
    'Artist One,Record,999401,LP,"Blue Note, UMe"\n' +
    'Artist Two,CD,999402,CD,Blue Note\n' +
    'Artist Three,Numbered,999403,LP,180g\n' +
    'Artist Four,Accent,999404,LP,Élan\n' +
    'Artist Five,Other,999405,CD,日本\n' +
    'Artist Six,Analog,999406,LP,Analogue Productions\n';
  payload.EXTRA = {}; payload.COVERS = {}; payload.PORTRAITS = {};
  await page.setViewportSize({ width: 320, height: 800 });
  await mockCloud(page, { payload });
  await page.goto('/hosted.html#view=labels');
  await expect(page.locator('#cloud-status')).toContainText('Cloud collection loaded.');
  await expect(page.locator('#vlabels')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#labels-view-total')).toHaveText('5 labels');
  await expect(page.locator('#labels-view-list button')).toHaveCount(5);
  await expect(page.locator('#labels-view-list')).not.toContainText('UMe');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.locator('#labels-view-nav [data-letter="0-9"]').click();
  await expect(page.locator('#labels-view-list button')).toHaveText(['180g']);
  await page.locator('#labels-view-nav [data-letter="E"]').click();
  await expect(page.locator('#labels-view-list button')).toHaveText(['Élan']);
  await expect(page.locator('#labels-view-nav [data-letter="other"]')).toBeVisible();
  await page.locator('#labels-view-nav [data-letter="other"]').click();
  await expect(page.locator('#labels-view-list button')).toHaveText(['日本']);
  await page.locator('#labels-view-search').fill('blue');
  await expect(page.locator('#labels-view-list button')).toHaveText(['Blue Note']);
  await page.locator('#labels-view-list button').click();
  await expect(page.locator('#artist-dlg h2')).toHaveText('Blue Note');
  await expect(page.locator('#artist-dlg')).toContainText('1 record · 1 CD');
  await page.locator('#artist-dlg [data-show-label]').click();
  await expect(page.locator('#labels-view')).toBeHidden();
  await expect(page.locator('#count')).toContainText('Blue Note');
  await page.locator('#vlabels').click();
  await expect(page).toHaveURL(/view=labels/);
  await page.reload();
  await expect(page.locator('#labels-view')).toBeVisible();
  await expect(page.locator('#labels-view-nav button')).toHaveCount(29);
  await page.locator('#labels-view-search').fill('no-such-label');
  await expect(page.locator('.labels-view-empty')).toBeVisible();
  await page.locator('#labels-view-search').fill('');
  await page.keyboard.press('/');
  await expect(page.locator('#labels-view-search')).toBeFocused();
});

test('unchanged artwork is cached across reloads while changed hashes are fetched', async ({ page }) => {
  const requests = [], payload = collectionPayload();
  await mockCloud(page, { payload, onAssets: hashes => requests.push(...hashes) });
  await page.goto('/hosted.html');
  await page.locator('#out .tile').scrollIntoViewIfNeeded();
  await expect(page.locator('#out .tile img')).toHaveAttribute('src', IMAGE);
  expect(requests).toEqual([HASH]);
  await page.reload();
  await page.locator('#out .tile').scrollIntoViewIfNeeded();
  await expect(page.locator('#out .tile img')).toHaveAttribute('src', IMAGE);
  expect(requests).toEqual([HASH]);
  const changedHash = 'c'.repeat(64);
  payload.COVERS['999123'] = changedHash;
  await page.reload();
  await page.locator('#out .tile').scrollIntoViewIfNeeded();
  await expect(page.locator('#out .tile img')).toHaveAttribute('src', IMAGE);
  expect(requests).toEqual([HASH, changedHash]);
});

test('offscreen covers wait until their records become visible', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  const payload = collectionPayload(), requested = [];
  payload.CSV = 'Artist,Title,release_id,CollectionFolder,Date Added\n';
  payload.COVERS = {};
  payload.PORTRAITS = {};
  for (let i = 0; i < 80; i++) {
    payload.CSV += 'Cloud Test Artist,Cloud Album ' + i + ',' + (999000 + i) + ',Jazz,2026-01-01 00:00:00\n';
    payload.COVERS[999000 + i] = i.toString(16).padStart(64, '0');
  }
  const lastHash = payload.COVERS[999079];
  await mockCloud(page, { payload, onAssets: hashes => requested.push(...hashes) });
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile')).toHaveCount(80);
  await expect(page.locator('#out .tile img').first()).toHaveAttribute('src', IMAGE);
  expect(requested).not.toContain(lastHash);
  expect(requested.length).toBeLessThan(80);
  await page.locator('#q').fill('Cloud Album 79');
  await expect(page.locator('#out .tile')).toHaveCount(1);
  await expect(page.locator('#out .tile img')).toHaveAttribute('src', IMAGE);
  expect(requested).toContain(lastHash);
});

test('failed artwork leaves records usable and can be retried', async ({ page }) => {
  let failing = true;
  await mockCloud(page, {
    assetGate: async (hashes, route) => {
      if (!failing) return;
      await route.fulfill({
        status: 503,
        headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
        body: JSON.stringify({ message: 'Test artwork outage' })
      });
      return false;
    }
  });
  await page.goto('/hosted.html');
  await expect(page.locator('#out')).toContainText('Cloud Test Album');
  await page.locator('#out .tile').scrollIntoViewIfNeeded();
  await expect(page.locator('#artwork-status')).toContainText('Some artwork could not load');
  await expect(page.locator('#collection-status')).toBeVisible();
  failing = false;
  await page.locator('#artwork-retry').click();
  await expect(page.locator('#out .tile img')).toHaveAttribute('src', IMAGE);
  await expect(page.locator('#artwork-retry')).toBeHidden();
  await expect(page.locator('#collection-status')).toBeHidden();
});

test('saving notes while artwork is pending preserves all cloud image references', async ({ page }) => {
  let releaseArtwork, saved;
  const gate = new Promise(resolve => { releaseArtwork = resolve; });
  await page.addInitScript(() => {
    sessionStorage.setItem('collection-owner-session', JSON.stringify({
      user: { id: 'e585fe35-5450-4588-b33a-0098fbf93415' },
      access_token: 'test-access', refresh_token: 'test-refresh', expires_at: 9999999999
    }));
  });
  await mockCloud(page, { owner: true, assetGate: () => gate, onSave: payload => { saved = payload; } });
  try {
    await page.goto('/hosted.html');
    await expect(page.locator('#cloud-status')).toContainText('Owner signed in');
    await page.locator('#out .tile').click();
    await page.getByRole('textbox', { name: 'NOTES', exact: true }).fill('Edited before artwork loaded');
    await expect.poll(() => saved && saved.CSV).toContain('Edited before artwork loaded');
    expect(saved.COVERS).toEqual({ '999123': HASH });
    expect(saved.PORTRAITS).toEqual({ 'cloud test artist': PORTRAIT_HASH });
    expect(saved.CSV).not.toContain('cloud-asset:');
  } finally { releaseArtwork(); }
});

test('hosted cloud failure does not display stale browser data or export an empty backup', async ({ page }) => {
  await seedLegacyData(page);
  await mockCloud(page, { status: 503 });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('Cloud unavailable. No collection loaded.');
  await expect(page.locator('#out .tile')).toHaveCount(0);
  await expect(page.locator('#loading-skeleton')).toBeHidden();
  await expect(page.locator('#collection-login-status')).toContainText('Could not load your private collection');
  await expect(page.locator('#save-html-to-btn')).toBeHidden();
});

test('an unpublished hosted collection does not fall back to a legacy local import', async ({ page }) => {
  await seedLegacyData(page);
  await mockCloud(page, { published: false });
  await page.goto('/hosted.html');
  await expect(page.locator('#cloud-status')).toContainText('No cloud collection published yet.');
  await expect(page.locator('#out .tile')).toHaveCount(0);
  await page.locator('#collection-tools > summary').click();
  await page.locator('#save-html-to-btn').click();
  await expect(page.locator('#notice-message')).toContainText('Cannot export a backup before the cloud collection has loaded.');
});

test('HTML exported from the hosted shell contains current data and opens offline', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let releasePortrait;
  const portraitGate = new Promise(resolve => { releasePortrait = resolve; });
  const requested = [];
  await page.addInitScript(() => {
    window.showSaveFilePicker = undefined;
  });
  await mockCloud(page, {
    onAssets: hashes => requested.push(...hashes),
    assetGate: hashes => hashes.includes(PORTRAIT_HASH) ? portraitGate : undefined
  });
  await page.goto('/hosted.html');
  await expect(page.locator('#out .tile')).toHaveCount(1);
  await page.locator('#vartists').click();
  await page.locator('#artists-view-search').fill('Cloud Test Artist');
  await page.locator('#vlabels').click();
  await page.locator('#labels-view-search').fill('temporary label search');
  await page.locator('#fact-toggle').click();
  await page.locator('#collection-tools > summary').click();
  const downloaded = page.waitForEvent('download');
  await page.locator('#save-html-to-btn').click();
  try {
    await expect.poll(() => requested.includes(PORTRAIT_HASH)).toBe(true);
    await expect(page.locator('#artwork-status')).toContainText('Preparing complete HTML backup');
  } finally { releasePortrait(); }
  const download = await downloaded;
  const backupPath = testInfo.outputPath('collection-backup.html');
  await download.saveAs(backupPath);
  const html = readFileSync(backupPath, 'utf8');
  function dataBlock(name, variable) {
    const start = '/*<DATA:' + name + '>*/var ' + variable + '=';
    const end = ';/*</DATA:' + name + '>*/';
    const first = html.indexOf(start);
    expect(first).toBeGreaterThan(-1);
    return JSON.parse(html.slice(first + start.length, html.indexOf(end, first)));
  }
  expect(dataBlock('CSV', 'CSV')).toContain('Cloud Test Album');
  expect(dataBlock('CSV', 'CSV')).toContain('Cloud listening note');
  expect(dataBlock('EXTRA', 'EXTRA')).toEqual(EXTRA);
  expect(dataBlock('COVERS', 'EMBEDDED_COVERS')).toEqual({ '999123': IMAGE });
  expect(dataBlock('PORTRAITS', 'EMBEDDED_PORTRAITS')).toEqual({ 'cloud test artist': IMAGE });
  expect(dataBlock('META', 'DATA_META').hostedShell).toBeUndefined();
  expect(html).toContain('class="record-shop-shelf"');
  expect(html).not.toContain('data-controls-ready=""');
  await page.goto(pathToFileURL(backupPath).href);
  await expect(page.locator('#cloud-status')).toContainText('Local file mode.');
  await expect(page.locator('#out .tile')).toHaveCount(1);
  await expect(page.locator('#out')).toContainText('Cloud Test Album');
  await expect(page.locator('#out .tile img')).toHaveAttribute('src', IMAGE);
  await expect(page.locator('.record-shop-shelf svg')).toBeVisible();
  await expect(page.locator('#daily-fact-panel')).toBeHidden();
  await expect(page.locator('#fact-toggle')).toHaveAttribute('aria-expanded', 'false');
  await page.locator('#fact-toggle').click();
  await expect(page.locator('#daily-fact-panel')).toBeVisible();
  await page.locator('#shelf-journal').click();
  await expect(page.locator('#journal-dlg')).toBeVisible();
  await page.locator('#journal-close').click();
  await expect(page.locator('#mobile-more')).toHaveCount(1);
  await expect(page.locator('.seg button:visible')).toHaveText(['Records', 'CDs', 'Artists', 'Labels']);
  await page.locator('#vlabels').click();
  await expect(page.locator('#labels-view-search')).toHaveValue('');
  await expect(page.locator('#labels-view-nav button')).toHaveCount(29);
  await page.locator('#vgrid').click();
  await expect(page.locator('#filters-body #chips')).toHaveCount(1);
  await page.setViewportSize({ width: 1152, height: 900 });
  await expect(page.locator('.bar > #chips')).toBeVisible();
  await expect(page.locator('.seg #vjazz')).toBeVisible();
  await expect(page.locator('.seg #vwishlist')).toBeVisible();
  await openBrowseControls(page);
  await expect(page.locator('.listening-row #random')).toBeVisible();
  await expect(page.locator('#mobile-more')).toBeHidden();
});
