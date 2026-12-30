const { test, expect } = require('@playwright/test');
const { readFileSync } = require('node:fs');

const CLOUD_ORIGIN = 'https://jrrhnegaokissvkrkted.supabase.co';
const CLOUD_PATH = '/rest/v1/collection_state';
const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, OPTIONS',
  'access-control-allow-headers': 'apikey, content-type, authorization'
};
const EMPTY_CLOUD_STATE = [{ version: 1, payload: null }];

test.beforeEach(async ({ page }) => {
  await page.route('https://fonts.googleapis.com/**', (route) => route.abort());
  await page.route('https://fonts.gstatic.com/**', (route) => route.abort());
});

async function mockCloud(page, { status = 200, message = '' } = {}) {
  await page.addInitScript(() => sessionStorage.setItem('collection-owner-session', JSON.stringify({
    user: { id: 'e585fe35-5450-4588-b33a-0098fbf93415' },
    access_token: 'test-access', refresh_token: 'test-refresh', expires_at: 9999999999
  })));
  await page.route(CLOUD_ORIGIN + '/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS_HEADERS });
      return;
    }
    if (url.pathname === '/auth/v1/user') {
      await route.fulfill({ headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'e585fe35-5450-4588-b33a-0098fbf93415' }) });
      return;
    }
    if (/^\/rest\/v1\/collection_(prices|wishlist|favourites|journal)$/.test(url.pathname)) {
      await route.fulfill({ headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
        body: JSON.stringify([{ version: 0, prices: {}, items: [] }]) });
      return;
    }
    if (url.pathname !== CLOUD_PATH) {
      await route.fulfill({ status: 404, headers: CORS_HEADERS, body: '' });
      return;
    }
    const body = status === 200 ? EMPTY_CLOUD_STATE : { message };
    await route.fulfill({
      status,
      headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
  });
}

async function openCollection(page) {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#cloud-status')).not.toHaveClass(/is-loading/);
  await expect(page.locator('#out')).not.toBeEmpty();
}

function shownCount(text) {
  const match = text.match(/Showing (\d+) of/);
  return match ? Number(match[1]) : NaN;
}

test('search and reset update the visible collection', async ({ page }) => {
  await mockCloud(page);
  await openCollection(page);
  const initialCount = await page.locator('#out .tile').count();
  expect(initialCount).toBeGreaterThan(0);

  await page.locator('#q').fill('e2e-no-matching-record-91827');
  await expect(page.locator('#out .empty')).toBeVisible();
  await expect(page.locator('#count')).toContainText('Showing 0 of');

  await page.locator('#browse-options > summary').click();
  await page.locator('#reset-filters-btn').click();
  await expect(page.locator('#out .tile')).toHaveCount(initialCount);
});

test('Artists view searches, sorts and opens spotlights without changing record filters', async ({ page }) => {
  await mockCloud(page);
  await openCollection(page);
  await page.locator('#q').fill('miles');
  await expect(page.locator('#count')).toContainText('Search: miles');
  await page.locator('#vartists').click();
  await expect(page.locator('#vartists')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.row1 > .artists-view-toolbar')).toBeVisible();
  await page.locator('#vlabels').click();
  await expect(page.locator('.row1 > .labels-view-toolbar')).toBeVisible();
  await page.locator('#vartists').click();
  await expect(page.locator('#artists-view-grid .artists-view-card')).toHaveCount(60);
  await page.locator('#artists-view-more').click();
  await expect(page.locator('#artists-view-grid .artists-view-card')).toHaveCount(120);
  await page.locator('#artists-view-sort').selectOption('count');
  await expect(page.locator('#artists-view-grid .artists-view-card')).toHaveCount(60);
  await page.locator('#artists-view-search').fill('Apocalyptica');
  await expect(page.locator('#artists-view-grid .artists-view-card')).toHaveCount(1);
  await expect(page.locator('#artists-view-grid .artists-view-card')).toHaveText('Apocalyptica');
  await page.locator('#artists-view-grid .artists-view-card').click();
  await expect(page.locator('#artist-dlg h2')).toHaveText('Apocalyptica');
  await page.locator('#artist-dlg [data-show-artist]').click();
  await expect(page.locator('#artists-view')).toBeHidden();
  await expect(page.locator('#vgrid')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#count')).toContainText('Artist: Apocalyptica');
  await page.locator('#q').fill('miles');
  await expect(page.locator('#count')).toContainText('Search: miles');
  await page.locator('#vartists').click();
  await expect(page).toHaveURL(/view=artists/);
  await page.reload();
  await expect(page.locator('#artists-view')).toBeVisible();
  await page.locator('#vgrid').click();
  await expect(page.locator('#q')).toHaveValue('miles');
});

test('Artists view fits seven portraits per row on desktop', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockCloud(page);
  await openCollection(page);
  await page.locator('#vartists').click();
  const positions = await page.locator('#artists-view-grid .artists-view-card').evaluateAll(cards =>
    cards.slice(0, 8).map(card => card.getBoundingClientRect().top));
  expect(positions).toHaveLength(8);
  expect(positions.slice(0, 7).every(top => top === positions[0])).toBe(true);
  expect(positions[7]).toBeGreaterThan(positions[0]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
});

test('Artists view fits a narrow phone and retains its own search', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await mockCloud(page);
  await openCollection(page);
  await page.locator('#vartists').click();
  await expect(page.locator('#artists-view')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.locator('#artists-view-search').fill('no-such-artist-98127');
  await expect(page.locator('.artists-view-empty')).toBeVisible();
  await page.locator('#vcd').click();
  await page.locator('#vartists').click();
  await expect(page.locator('#artists-view-search')).toHaveValue('no-such-artist-98127');
  await page.locator('#artists-view-search').fill('');
  await page.keyboard.press('/');
  await expect(page.locator('#artists-view-search')).toBeFocused();
});

test('folder chips filter the collection', async ({ page }) => {
  await mockCloud(page);
  await openCollection(page);
  const initialCount = shownCount(await page.locator('#count').innerText());
  const chips = page.locator('#chips button[data-folder]');
  let selectedChip;

  for (let index = 1; index < await chips.count(); index++) {
    const chip = chips.nth(index);
    const folderCount = Number(await chip.locator('.n').innerText());
    if (folderCount > 0 && folderCount < initialCount) {
      selectedChip = chip;
      break;
    }
  }

  expect(selectedChip).toBeTruthy();
  const folder = await selectedChip.getAttribute('data-folder');
  await selectedChip.click();
  await expect(selectedChip).toHaveAttribute('aria-pressed', 'true');
  await expect(selectedChip).toBeFocused();
  await expect(page.locator('#count')).toContainText('Folder: ' + folder);
  expect(shownCount(await page.locator('#count').innerText())).toBeLessThan(initialCount);
});

test('an unreadable saved import is reported and can be recovered without deleting it', async ({ page }, testInfo) => {
  const csv = 'Artist,Title,release_id,Recording Year Start,Recording Date Status\nRecovery artist,Broken recording date,999991,not-a-year,user\n';
  await mockCloud(page);
  await page.addInitScript(csv => {
    localStorage.setItem('rcImportedCSV', csv);
    localStorage.setItem('rcImportedAt', '2099-01-01T00:00:00.000Z');
  }, csv);
  await openCollection(page);
  await expect(page.locator('#notice-message')).toContainText('Could not load the saved CSV import');
  await expect(page.locator('#notice-message')).toContainText('original is kept');
  expect(await page.locator('#out .tile').count()).toBeGreaterThan(0);
  expect(await page.evaluate(() => localStorage.getItem('rcImportedCSV'))).toBe(csv);
  expect(await page.evaluate(() => localStorage.getItem('rcImportedAt'))).toBe('2099-01-01T00:00:00.000Z');
  await page.locator('#collection-tools > summary').click();
  const downloaded = page.waitForEvent('download');
  await page.locator('#recover-import-btn').click();
  const path = testInfo.outputPath('recovered.csv');
  await (await downloaded).saveAs(path);
  expect(readFileSync(path, 'utf8')).toBe(csv);
});

test('record navigation fits on one row with accessible external links', async ({ page }) => {
  await mockCloud(page);
  await page.addInitScript(() => {
    localStorage.setItem('rcImportedCSV',
      'Artist,Title,release_id,Format\nNavigation Artist,Navigation Album,999986,LP\n');
    localStorage.setItem('rcImportedAt', '2099-01-01T00:00:00.000Z');
  });
  await openCollection(page);
  await page.locator('#out .tile').filter({ hasText: 'Navigation Album' }).click();
  const nav = page.locator('#dlg .d-nav');
  await expect(nav.getByRole('link', { name: 'Discogs' })).toHaveAttribute('href', 'https://www.discogs.com/release/999986');
  await expect(nav.getByRole('link', { name: 'Wikipedia' })).toHaveAttribute('href', /wikipedia\.org/);
  await expect(nav.locator('[data-remove]')).toHaveCount(0);
  for (const width of [320, 375, 480, 600, 900]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(nav.getByRole('button', { name: 'Previous' })).toHaveText('Previous');
    await expect(nav.getByRole('button', { name: 'Next' })).toHaveText('Next');
    await expect(nav.getByRole('button', { name: 'Previous' })).toBeVisible();
    await expect(nav.getByRole('button', { name: 'Next' })).toBeVisible();
    expect(await nav.evaluate(el => {
      const bounds = el.getBoundingClientRect();
      const controls = [...el.querySelectorAll('button, a')];
      const first = controls[0].getBoundingClientRect();
      const last = controls[controls.length - 1].getBoundingClientRect();
      return el.scrollWidth <= el.clientWidth &&
        Math.abs((first.left - bounds.left) - (bounds.right - last.right)) <= 1 &&
        controls.every(control => {
        const rect = control.getBoundingClientRect();
        return rect.top === first.top &&
          rect.left >= bounds.left && rect.right <= bounds.right &&
          control.scrollWidth <= control.clientWidth;
      });
    }), `Navigation at ${width}px`).toBe(true);
  }
  const details = page.locator('#dlg details').filter({ has: page.getByText('Release details', { exact: true }) });
  const remove = details.getByRole('button', { name: 'Remove from collection' });
  await expect(remove).toBeHidden();
  await details.locator('summary').click();
  await expect(remove).toBeVisible();
});

test('legacy local scores are discarded without losing other edits or imported classifications', async ({ page }) => {
  await mockCloud(page);
  await page.addInitScript(() => {
    if (localStorage.getItem('classification-fixture-seeded')) return;
    localStorage.setItem('classification-fixture-seeded', '1');
    localStorage.setItem('rcImportedCSV',
      'Artist,Title,release_id,Format,Collection Personal Score,Music Classification,Sound Classification,Record Issues\n' +
      'Classification artist,Legacy album,999991,LP,S-Tier (Superb),,,\n' +
      'Classification artist,Imported album,999992,LP,,B-Tier (Good),D-Tier (Below Average),"Slight noise, not distracting"\n');
    localStorage.setItem('rcImportedAt', '2099-01-01T00:00:00.000Z');
    localStorage.setItem('rcEdits_v1', JSON.stringify({
      '999991': { sl: 'A-Tier (Amazing)', n: 'Keep this listening note', t: '2099-02-01T00:00:00.000Z' }
    }));
  });
  await openCollection(page);
  await page.locator('#out .tile').filter({ hasText: 'Legacy album' }).click();
  await expect(page.getByLabel('Music classification', { exact: true })).toHaveValue('');
  await expect(page.getByLabel('NOTES')).toHaveValue('Keep this listening note');
  const savedEdit = await page.evaluate(() => JSON.parse(localStorage.getItem('rcEdits_v1'))['999991']);
  expect(savedEdit).not.toHaveProperty('sl');
  expect(savedEdit.n).toBe('Keep this listening note');
  await page.keyboard.press('Escape');
  await page.locator('#out .tile').filter({ hasText: 'Imported album' }).click();
  await expect(page.getByLabel('Music classification', { exact: true })).toHaveValue('B-Tier (Good)');
  await expect(page.getByLabel('Sound classification', { exact: true })).toHaveValue('D-Tier (Below Average)');
  await expect(page.getByLabel('Record issues', { exact: true })).toHaveValue('Slight noise, not distracting');
});

test('newer local CD comments win duplicate merging without clearing legacy fields', async ({ page }) => {
  await mockCloud(page);
  await page.addInitScript(() => {
    if (localStorage.getItem('merge-fixture-seeded')) return;
    localStorage.setItem('merge-fixture-seeded', '1');
    localStorage.setItem('rcImportedCSV',
      'Artist,Title,release_id,Format,App Last Modified,CD Comments\n' +
      'Merge artist,New comments CD,999991,CD,2026-01-01T00:00:00.000Z,Old comments\n' +
      'Merge artist,Cleared comments CD,999992,CD,2026-01-01T00:00:00.000Z,Old comments\n' +
      'Merge artist,Legacy local CD,999993,CD,2026-01-01T00:00:00.000Z,Keep these comments\n');
    localStorage.setItem('rcImportedAt', '2099-01-01T00:00:00.000Z');
    localStorage.setItem('fs-user-records-v4', JSON.stringify([
      { id: 999991, key: 'id:999991', mt: '2099-01-01T00:00:00.000Z', cdComments: 'New comments' },
      { id: 999992, key: 'id:999992', mt: '2099-01-01T00:00:00.000Z', cdComments: '' },
      { id: 999993, key: 'id:999993', mt: '2099-01-01T00:00:00.000Z' }
    ]));
  });
  await openCollection(page);
  await page.locator('#vcd').click();
  for (const [title, comments] of [
    ['New comments CD', 'New comments'],
    ['Cleared comments CD', ''],
    ['Legacy local CD', 'Keep these comments']
  ]) {
    await page.locator('#out .cd-item').filter({ hasText: title }).click();
    await expect(page.getByRole('textbox', { name: 'Comments', exact: true })).toHaveValue(comments);
    await page.locator('#dlg .x').click();
  }
  await expect(page).toHaveURL(/view=cd/);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('fs-state-v4')).view)).toBe('cd');
  await page.reload();
  await page.locator('#out .cd-item').filter({ hasText: 'New comments CD' }).click();
  await expect(page.getByRole('textbox', { name: 'Comments', exact: true })).toHaveValue('New comments');
});

test('Records and CDs retain independent sorting across switches, reloads and URL navigation', async ({ page }) => {
  await mockCloud(page);
  await openCollection(page);
  await page.locator('#browse-options > summary').click();
  await page.locator('#sort').selectOption('score');
  await page.locator('#dir').click();
  await page.locator('#vcd').click();
  await expect(page.locator('#sort')).toHaveValue('added');
  await page.locator('#browse-options > summary').click();
  await page.locator('#sort').selectOption('title');
  await page.locator('#dir').click();
  await page.locator('#vgrid').click();
  await expect(page.locator('#sort')).toHaveValue('score');
  await expect(page.locator('#dir')).toHaveAttribute('aria-label', 'Sort direction: ascending');
  await page.locator('#vtable').click();
  await expect(page.locator('#sort')).toHaveValue('score');
  await page.locator('#vcd').click();
  await expect(page.locator('#sort')).toHaveValue('title');
  await expect(page.locator('#dir')).toHaveAttribute('aria-label', 'Sort direction: descending');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('fs-state-v4') || '{}').mediaSort?.cd?.sort)).toBe('title');
  await expect(page).toHaveURL(/view=cd/);
  await page.reload();
  await expect(page.locator('#sort')).toHaveValue('title');
  await page.keyboard.press('g');
  await expect(page.locator('#sort')).toHaveValue('score');
  await expect(page.locator('#dir')).toHaveAttribute('aria-label', 'Sort direction: ascending');
  await page.evaluate(() => { location.hash = 'sort=artist&dir=1&view=cd'; });
  await expect(page.locator('#sort')).toHaveValue('artist');
  await expect(page.locator('#dir')).toHaveAttribute('aria-label', 'Sort direction: ascending');
  await page.locator('#vgrid').click();
  await expect(page.locator('#sort')).toHaveValue('score');
  await page.locator('#vcd').click();
  await expect(page.locator('#sort')).toHaveValue('artist');
});

test('searching reuses unchanged folder and queue controls', async ({ page }) => {
  await mockCloud(page);
  await openCollection(page);
  const chips = await page.locator('#chips button').first().elementHandle();
  const queue = await page.locator('#queue-list li').first().elementHandle();
  await page.locator('#q').fill('miles');
  await expect(page.locator('#count')).toContainText('Search: miles');
  expect(await chips.evaluate(node => node.isConnected)).toBe(true);
  expect(await queue.evaluate(node => node.isConnected)).toBe(true);
  await page.locator('#vcd').click();
  expect(await chips.evaluate(node => node.isConnected)).toBe(false);
  await page.locator('#q').fill('');
  await expect(page.locator('#count')).not.toContainText('Search:');
  const cdCount = await page.locator('#out .cd-item').count();
  await expect(page.locator('#chips button').first().locator('.n')).toHaveText(String(cdCount));
});

test('switches between sleeves, table, and jazz styles', async ({ page }) => {
  await mockCloud(page);
  await openCollection(page);
  await expect(page.locator('#out .grid')).toBeVisible();

  await page.locator('#vtable').click();
  await expect(page.locator('#out .tablewrap')).toBeVisible();
  await expect(page.locator('#vtable')).toHaveAttribute('aria-pressed', 'true');

  await page.locator('#vjazz').click();
  await expect(page.locator('#out .jazz-styles')).toBeVisible();
  await expect(page.locator('#vjazz')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.jazz-choice')).toHaveCount(19);
  await expect(page.locator('#jazz-style-name')).toHaveText('Modal jazz');
  const modalRecord = page.locator('.jazz-card').filter({ hasText: /kind of blue/i }).first();
  await expect(modalRecord.locator('.jazz-evidence')).not.toBeEmpty();
  await expect(modalRecord.locator('img')).toBeVisible();
  await expect(page.locator('.jazz-card .record-title').filter({ hasText: /birth of the blue/i })).toHaveCount(1);
  await page.locator('.jazz-choice[data-jazz-select="vocal"]').click();
  await page.locator('.jazz-context > summary').click();
  await expect(page.locator('.jazz-detail')).toContainText('Scat is wordless improvisation');
  await expect(page.locator('.jazz-context')).toContainText('Key listening');
  await expect(page.locator('.jazz-context')).toContainText('Frank Sinatra sits in the gray zone');
  await expect(page.locator('.jazz-card .jazz-evidence').first()).not.toBeEmpty();

  await page.locator('#vgrid').click();
  await expect(page.locator('#out .grid')).toBeVisible();
  await expect(page.locator('#vgrid')).toHaveAttribute('aria-pressed', 'true');
});

test('Jazz Styles hides collection filters without applying or clearing them', async ({ page }) => {
  await mockCloud(page);
  await openCollection(page);
  await page.locator('#q').fill('no-matching-record-98127');
  await expect(page.locator('#out .empty')).toBeVisible();
  await page.locator('#vjazz').click();
  await expect(page.locator('#out .jazz-styles')).toBeVisible();
  await expect(page.locator('.jazz-card .record-title').filter({ hasText: /kind of blue/i }).first()).toBeVisible();
  for (const selector of ['#q', '#chips', '#filter-home', '#random', '#discovery-btn', '#queue-btn', '.results-row']) {
    await expect(page.locator(selector)).toBeHidden();
  }
  await page.locator('#vgrid').click();
  await expect(page.locator('#q')).toHaveValue('no-matching-record-98127');
  await expect(page.locator('#out .empty')).toBeVisible();
});

test('CD view includes shared releases in its total without adding duplicate records', async ({ page }) => {
  await mockCloud(page);
  await openCollection(page);
  const initialCount = await page.locator('#out .tile').count();

  await page.locator('#vcd').click();
  await expect(page.locator('#out .cd-collection')).toBeVisible();
  await expect(page.locator('#vcd')).toHaveAttribute('aria-pressed', 'true');
  const cdCount = await page.locator('#out .cd-item').count();
  expect(cdCount).toBeGreaterThan(0);
  expect(cdCount).toBeLessThan(initialCount);
  await expect(page.locator('#record-count')).toHaveText(String(initialCount));
  await expect(page.locator('#cd-count')).toHaveText(String(cdCount));
  await expect(page.locator('#stats')).not.toContainText(/bonus CDs/i);
  await expect(page.locator('#fmt')).toBeHidden();
  await page.locator('#q').fill('e2e-no-matching-cd-91827');
  await expect(page.locator('#out .cd-item')).toHaveCount(0);
  await expect(page.locator('#out .empty')).toContainText(cdCount ? 'No CDs match' : 'No CDs in your collection yet');
  await page.locator('#browse-options > summary').click();
  await page.locator('#reset-filters-btn').click();
  await expect(page.locator('#out .cd-item')).toHaveCount(cdCount);

  await page.locator('#vgrid').click();
  await expect(page.locator('#out .tile')).toHaveCount(initialCount);
});

test('desktop toolbar uses a full-width search and keeps browsing controls accessible', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockCloud(page);
  await openCollection(page);
  const search = await page.locator('.bar .search').boundingBox();
  const bar = await page.locator('.bar').boundingBox();
  expect(Math.abs(search.x - bar.x)).toBeLessThan(1);
  expect(Math.abs(search.width - bar.width)).toBeLessThan(1);
  await expect(page.locator('.search-icon')).toBeVisible();
  const theme = await page.locator('#theme').boundingBox();
  const tools = await page.locator('#collection-tools > summary').boundingBox();
  expect(Math.abs(theme.y - tools.y)).toBeLessThan(1);
  await expect(page.locator('.tools-desktop-icon')).toBeVisible();

  const more = page.locator('#genres-more');
  await more.click();
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#chips')).toHaveClass(/expanded/);
  await more.click();
  await expect(more).toHaveAttribute('aria-expanded', 'false');

  await page.locator('#browse-options > summary').click();
  await page.locator('#tier').selectOption('S');
  await expect(page.locator('#browse-count')).toHaveText('1');
  await page.locator('#browse-options > summary').click();
  await expect(page.locator('#browse-count')).toBeVisible();
  await page.locator('#browse-options > summary').click();
  await page.locator('#reset-filters-btn').click();
  await expect(page.locator('#browse-count')).toBeHidden();
  await page.locator('#random').click();
  await expect(page.locator('#random-dlg')).toBeVisible();
  await page.locator('#random-close').click();
  await page.setViewportSize({ width: 601, height: 900 });
  await page.locator('#browse-options > summary').click();
  const panel = await page.locator('.browse-options-panel').boundingBox();
  expect(panel.x).toBeGreaterThanOrEqual(0);
  expect(panel.x + panel.width).toBeLessThanOrEqual(601);
  await expect(page.locator('#sort')).toBeVisible();
});

test('collection tools are grouped by type with exports last', async ({ page }) => {
  await mockCloud(page);
  await openCollection(page);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.locator('#collection-tools > summary').click();
    const groups = await page.locator('.tools-panel').evaluate(panel => {
      const result = [];
      for (const item of panel.children) {
        if (item.tagName === 'H3') result.push({ label: item.textContent, buttons: [] });
        else if (item.tagName === 'BUTTON') result[result.length - 1].buttons.push(item.id);
      }
      return result;
    });
    expect(groups.map(group => group.label)).toEqual([
      'Collection', 'Listening', 'Account & help', 'Import & recovery', 'Export & downloads'
    ]);
    expect(groups[0].buttons).toEqual(['covers-btn', 'photos-btn', 'details-btn', 'enrichment-btn', 'health-btn']);
    expect(groups[1].buttons).toEqual(['journal-btn']);
    expect(groups[3].buttons).toContain('import-csv-btn');
    expect(groups[3].buttons).toContain('import-html-btn');
    expect(groups[4].buttons).toEqual(['export-btn', 'save-html-to-btn', 'backup-public-prices-btn', 'recover-import-btn']);
    await expect(page.locator('#sessions-btn, #sessions-dlg, #fact-session')).toHaveCount(0);
    if (width < 768) await expect(page.locator('#tools-listening-heading')).toBeHidden();
    await page.locator('#covers-btn').click();
    await expect(page.locator('#covers-dlg')).toBeVisible();
    await page.locator('#covers-close').click();
    await page.locator('#collection-tools > summary').click();
    await page.locator('#export-btn').click();
    await expect(page.locator('#export-dlg')).toBeVisible();
    await page.locator('#export-close').click();
  }
});

test('mobile browsing uses two rows, More actions and removable genre filters', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockCloud(page);
  await openCollection(page);
  const total = await page.locator('#out .tile').count();
  await expect(page.locator('#vtable')).toBeHidden();
  await expect(page.locator('.seg button:visible')).toHaveCount(4);
  await expect(page.getByRole('button', { name: 'Favourites', exact: true })).toBeVisible();
  await expect(page.locator('.search kbd')).toBeHidden();
  await expect(page.locator('#q')).toHaveAttribute('placeholder', 'Search');
  await expect(page.locator('#queue-btn')).toBeHidden();
  await expect(page.locator('#chips')).toBeHidden();
  const search = await page.locator('.bar .search').boundingBox();
  const filters = await page.locator('#filters-btn').boundingBox();
  const favourites = await page.locator('#vfavourites').boundingBox();
  const tools = await page.locator('#collection-tools > summary').boundingBox();
  const more = await page.locator('#mobile-more > summary').boundingBox();
  expect(Math.abs(search.y - filters.y)).toBeLessThan(1);
  expect(Math.abs(favourites.y - filters.y)).toBeLessThan(1);
  expect(Math.abs(tools.y - filters.y)).toBeLessThan(1);
  expect(filters.x).toBeGreaterThanOrEqual(search.x + search.width);
  expect(filters.x + filters.width).toBeLessThanOrEqual(favourites.x);
  expect(favourites.x + favourites.width).toBeLessThanOrEqual(tools.x);
  expect(Math.abs(tools.x + tools.width - more.x - more.width)).toBeLessThan(1);
  expect(search.width).toBeGreaterThan(filters.width);

  await page.locator('#mobile-more > summary').click();
  for (const id of ['random', 'discovery-btn', 'vjazz', 'vwishlist']) {
    await expect(page.locator('#mobile-more #' + id)).toBeVisible();
  }
  await page.locator('#random').click();
  await expect(page.locator('#random-dlg')).toBeVisible();
  await expect(page.locator('#mobile-more')).not.toHaveAttribute('open', '');
  await page.locator('#random-close').click();
  await page.locator('#mobile-more > summary').click();
  await page.locator('#discovery-btn').click();
  await expect(page.locator('#discovery-dlg')).toBeVisible();
  await page.locator('#discovery-close').click();
  await page.locator('#mobile-more > summary').click();
  await page.locator('#vjazz').click();
  await expect(page.locator('#mobile-more')).toHaveAttribute('data-view', 'jazz');
  await expect(page.locator('#mobile-more')).not.toHaveAttribute('open', '');
  await expect(page.locator('#q')).toBeHidden();
  await expect(page.locator('#filters-btn')).toBeHidden();
  await expect(page.locator('#vfavourites')).toBeVisible();
  await expect(page.locator('.results-row')).toBeHidden();
  await page.locator('#vgrid').click();

  await page.locator('#filters-btn').click();
  const genres = page.getByRole('combobox', { name: 'Genre', exact: true });
  await expect(genres).toBeVisible();
  await expect(page.locator('#filters-body #chips')).toBeHidden();
  const jazzCount = Number((await genres.locator('option[value="Jazz"]').innerText()).match(/\((\d+)\)$/)[1]);
  await genres.selectOption('Jazz');
  await page.getByRole('combobox', { name: 'Missing information' }).selectOption('cover');
  await expect(page.locator('#filter-count')).toHaveText('2');
  await expect(page.locator('#filters-btn')).toHaveAttribute('aria-label', 'Filters, 2 active filters');
  await page.locator('#filters-show').click();
  await expect(page.locator('.filter-caption')).toHaveText('Active filters:');
  await expect(page.locator('[data-clear-filter="folder"]')).toHaveText('Genre: Jazz ✕');
  await expect(page.locator('[data-clear-filter="missing"]')).toHaveText('Missing cover ✕');
  await page.locator('[data-clear-filter="missing"]').click();
  await expect(page.locator('#count > span').first()).toHaveText(jazzCount + ' records');
  await expect(page.locator('#out .tile')).toHaveCount(jazzCount);
  await page.locator('[data-clear-filter="folder"]').click();
  await expect(page.locator('#out .tile')).toHaveCount(total);
  await expect(page.locator('#filter-count')).toBeHidden();
  await expect(page.locator('#filters-btn')).toHaveAttribute('aria-label', 'Filters');
  await expect(page.locator('[data-clear-filter="folder"]')).toHaveCount(0);
  await expect(page.locator('#genre-select')).toHaveValue('All');

  await page.locator('#q').fill('Miles Davis');
  await expect(page.locator('[data-clear-filter="q"]')).toBeVisible();
  await page.locator('#mobile-more > summary').click();
  await page.locator('#mobile-more > summary').press('Escape');
  await expect(page.locator('#q')).toHaveValue('Miles Davis');
});

test('mobile queue badge reflects additions, reloads and removal of the final item', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockCloud(page);
  await openCollection(page);
  for (let index = 0; index < 3; index++) {
    await page.locator('#out .tile').nth(index).click();
    await page.locator('#dlg [data-queue-add]').click();
    await page.locator('#dlg .x').click();
  }
  const badge = page.locator('.results-row #queue-btn');
  await expect(badge).toHaveText('Play next · 3');
  await page.locator('#vcd').click();
  await expect(badge).toBeHidden();
  await page.locator('#vgrid').click();
  await expect(badge).toBeVisible();
  await expect(badge).toHaveText('Play next · 3');
  await page.reload();
  await expect(badge).toHaveText('Play next · 3');
  await page.locator('#queue-btn').click();
  for (let index = 0; index < 3; index++) {
    await page.locator('#queue-list [data-queue-action="remove"]').first().click();
  }
  await page.locator('#queue-close').click();
  await expect(badge).toBeHidden();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('rcQueue_v1')))).toEqual([]);
});

test('record sleeves use a denser grid with aligned card bottoms', async ({ page }) => {
  await mockCloud(page);
  await openCollection(page);
  async function firstRow() {
    return page.locator('#out .record-card > .tile').evaluateAll(tiles => {
      const bounds = tiles.map(tile => tile.getBoundingClientRect());
      return bounds.filter(rect => Math.abs(rect.top - bounds[0].top) < 1)
        .map(rect => ({ top: rect.top, bottom: rect.bottom }));
    });
  }
  await page.locator('#out .tile .artist').nth(0).evaluate(node => {
    node.textContent = 'A very long artist name that wraps across multiple lines';
  });
  for (const [width, columns] of [[1024, 6], [1280, 7], [1440, 7], [390, 3]]) {
    await page.setViewportSize({ width, height: 900 });
    await page.locator('#out .tile').first().scrollIntoViewIfNeeded();
    const row = await firstRow();
    expect(row, `columns at ${width}px`).toHaveLength(columns);
    for (const card of row) expect(Math.abs(card.bottom - row[0].bottom)).toBeLessThan(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.locator('#vcd').click();
  await page.locator('#out .tile').first().scrollIntoViewIfNeeded();
  const cdRow = await firstRow();
  expect(cdRow).toHaveLength(6);
  for (const card of cdRow) expect(Math.abs(card.bottom - cdRow[0].bottom)).toBeLessThan(1);
});

test('record and CD cards show unobscured covers above compact details', async ({ page }) => {
  await mockCloud(page);
  await page.addInitScript(() => {
    localStorage.setItem('rcImportedCSV',
      'Artist,Title,release_id,Format,Year\n' +
      'A very long record artist name,An exceptionally long record title for testing,999981,LP,1957\n' +
      'CD artist,CD album,999982,CD,1959\n' +
      'Missing artist,Missing cover,999983,LP,1960\n');
    localStorage.setItem('rcImportedAt', '2099-01-01T00:00:00.000Z');
  });
  await openCollection(page);
  await page.evaluate(async () => {
    const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aWQAAAAASUVORK5CYII=';
    await idbPut('cover:999981', image);
    await idbPut('cover:999982', image);
  });
  await page.reload();
  for (const [view, title, artist] of [
    ['#vgrid', 'An exceptionally long record title for testing', 'A very long record artist name'],
    ['#vcd', 'CD album', 'CD artist']
  ]) {
    await page.locator(view).click();
    const card = page.locator('#out .tile').filter({ hasText: title });
    await expect(card.locator('.cover')).toBeVisible();
    await expect.poll(() => card.locator('.cover').evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
    await expect(card.locator('.veil')).toHaveCount(0);
    await expect(card).toHaveAttribute('aria-label', new RegExp(artist + ' — ' + title));
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      const layout = await card.evaluate(tile => {
        const cover = tile.querySelector('.cover').getBoundingClientRect();
        const title = tile.querySelector('.ttl');
        const artist = tile.querySelector('.artist');
        return {
          square: Math.abs(cover.width - cover.height) < 1,
          titleBelowCover: title.getBoundingClientRect().top >= cover.bottom,
          artistBelowTitle: artist.getBoundingClientRect().top >= title.getBoundingClientRect().bottom,
          titleEllipsis: getComputedStyle(title).textOverflow,
          artistEllipsis: getComputedStyle(artist).textOverflow
        };
      });
      expect(layout).toEqual({ square: true, titleBelowCover: true, artistBelowTitle: true,
        titleEllipsis: 'ellipsis', artistEllipsis: 'ellipsis' });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    await card.click();
    await expect(page.locator('#dlg')).toBeVisible();
    await page.keyboard.press('Escape');
  }
  await page.locator('#vgrid').click();
  await expect(page.locator('#out .tile').filter({ hasText: 'Missing cover' }).locator('.cover-placeholder')).toBeVisible();
});

test('responsive header stays compact with visible artwork and restores desktop controls', async ({ page }) => {
  await mockCloud(page);
  await openCollection(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  expect((await page.locator('#subtitle').boundingBox()).y).toBeLessThan(80);
  for (const width of [294, 320, 390, 600, 601, 768, 900, 1152, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(() => page.locator('#mobile-more').evaluate(el => el.hidden)).toBe(width > 600);
    const layout = await page.evaluate(() => {
      const title = document.querySelector('.record-shop h1'), range = document.createRange();
      const theme = document.querySelector('#theme'), themeIcon = theme.querySelector('svg');
      range.selectNodeContents(title);
      const eyebrowRange = document.createRange();
      eyebrowRange.selectNodeContents(document.querySelector('#subtitle'));
      const heading = document.querySelector('.record-collection .collection-intro h2');
      return {
        overflow: document.documentElement.scrollWidth > innerWidth,
        headerHeight: document.querySelector('.record-shop').offsetHeight,
        toolbarHeight: document.querySelector('.bar').offsetHeight,
        titleRight: range.getBoundingClientRect().right,
        artLeft: document.querySelector('.record-shop-shelf svg').getBoundingClientRect().left,
        themeWidth: theme.getBoundingClientRect().width,
        themeHeight: theme.getBoundingClientRect().height,
        themeBorder: parseFloat(getComputedStyle(theme).borderTopWidth),
        themeIconWidth: themeIcon.getBoundingClientRect().width,
        themeIconHeight: themeIcon.getBoundingClientRect().height,
        eyebrowLeft: document.querySelector('#subtitle').getBoundingClientRect().left,
        eyebrowRight: eyebrowRange.getBoundingClientRect().right,
        eyebrowBottom: eyebrowRange.getBoundingClientRect().bottom,
        artTop: document.querySelector('.record-shop-shelf svg').getBoundingClientRect().top,
        recordsLeft: document.querySelector('#record-count').getBoundingClientRect().left,
        headingOverflow: heading.scrollWidth > heading.clientWidth
      };
    });
    expect(layout.overflow).toBe(false);
    await expect(page.locator('.record-shop-shelf svg')).toBeVisible();
    if (width <= 600) {
      expect(layout.headerHeight).toBeLessThanOrEqual(230);
      expect(Math.abs(layout.recordsLeft - layout.eyebrowLeft)).toBeLessThan(1);
      expect(layout.toolbarHeight).toBeLessThanOrEqual(135);
      expect(layout.titleRight).toBeLessThanOrEqual(layout.artLeft);
      expect(layout.eyebrowRight <= layout.artLeft || layout.eyebrowBottom <= layout.artTop).toBe(true);
      expect(layout.headingOverflow).toBe(false);
      expect(layout.themeIconWidth).toBeLessThanOrEqual(18);
      expect(layout.themeIconHeight).toBeLessThanOrEqual(18);
      expect(layout.themeBorder).toBe(0);
      expect(layout.themeWidth).toBeGreaterThanOrEqual(44);
      expect(layout.themeHeight).toBeGreaterThanOrEqual(44);
      await expect(page.locator('#filters-body #chips')).toHaveCount(1);
    } else {
      expect(layout.themeIconWidth).toBe(22);
      expect(layout.themeIconHeight).toBe(22);
      expect(layout.themeBorder).toBe(1);
      await expect(page.locator('.bar > #chips')).toBeVisible();
      await expect(page.locator('.seg #vjazz')).toBeVisible();
      await expect(page.locator('.seg button:visible')).toHaveText(['Records', 'CDs', 'Favourites♥', 'Artists', 'Labels', 'Jazz styles', 'Wishlist', 'Table']);
      await page.locator('#browse-options > summary').click();
      await expect(page.locator('.listening-row #queue-btn')).toBeVisible();
      await page.locator('#browse-options > summary').click();
    }
  }
  await page.locator('#theme').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('.record-shop-shelf svg')).toBeVisible();
  await page.locator('#theme').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.addStyleTag({ content: '.record-shop h1{font-family:Arial,sans-serif}' });
  await page.setViewportSize({ width: 320, height: 844 });
  await expect.poll(() => page.locator('.record-shop').evaluate(el => el.offsetHeight)).toBeLessThanOrEqual(230);
  await expect(page.locator('.record-shop-shelf svg')).toBeVisible();
});

for (const { name, savedTheme, hash, expectedTheme, colorScheme, width } of [
  { name: 'saved theme', savedTheme: 'light', hash: '', expectedTheme: 'light', colorScheme: 'dark', width: 320 },
  { name: 'URL theme override', savedTheme: 'light', hash: '#theme=dark', expectedTheme: 'dark', colorScheme: 'light', width: 390 }
]) test('mobile private loading preserves ' + name, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  await page.emulateMedia({ colorScheme });
  await page.addInitScript(theme => {
    localStorage.setItem('fs-state-v4', JSON.stringify({ theme }));
    sessionStorage.setItem('collection-owner-session', JSON.stringify({
      user: { id: 'e585fe35-5450-4588-b33a-0098fbf93415' },
      access_token: 'test-access', refresh_token: 'test-refresh', expires_at: 9999999999
    }));
  }, savedTheme);
  let requestStarted;
  let releaseResponse;
  const started = new Promise((resolve) => { requestStarted = resolve; });
  const responseGate = new Promise((resolve) => { releaseResponse = resolve; });

  await page.route(CLOUD_ORIGIN + '/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS_HEADERS });
      return;
    }
    if (url.pathname === '/auth/v1/user') {
      await route.fulfill({ headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'e585fe35-5450-4588-b33a-0098fbf93415' }) });
      return;
    }
    if (/^\/rest\/v1\/collection_(prices|wishlist|favourites|journal)$/.test(url.pathname)) {
      await route.fulfill({ headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
        body: JSON.stringify([{ version: 0, prices: {}, items: [] }]) });
      return;
    }
    if (url.pathname !== CLOUD_PATH) {
      await route.fulfill({ status: 404, headers: CORS_HEADERS, body: '' });
      return;
    }
    requestStarted();
    await responseGate;
    await route.fulfill({
      status: 200,
      headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
      body: JSON.stringify(EMPTY_CLOUD_STATE)
    });
  });

  await page.goto('/hosted.html' + hash, { waitUntil: 'domcontentloaded' });
  try {
    await started;
    await expect(page.locator('html')).toHaveAttribute('data-theme', expectedTheme);
    await expect(page.locator('#cloud-status')).toHaveClass(/is-loading/);
    await expect(page.locator('#collection-login')).toBeVisible();
    await expect(page.locator('.wrap')).toBeHidden();
    await expect(page.locator('.bar')).not.toHaveAttribute('data-controls-ready');
    await expect(page.locator('.bar .seg')).toBeHidden();
  } finally {
    releaseResponse();
  }

  await expect(page.locator('#cloud-status')).not.toHaveClass(/is-loading/);
  await expect(page.locator('#loading-skeleton')).toBeHidden();
  await expect(page.locator('.bar')).toHaveAttribute('data-controls-ready', '');
  await expect(page.locator('.seg button:visible')).toHaveText(['Records', 'CDs', 'Artists', 'Labels']);
  await expect(page.locator('#mobile-more')).toBeVisible();
  await expect(page.locator('#collection-login')).toBeHidden();
  await expect(page.locator('.wrap')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', expectedTheme);
});

test('keeps the collection hidden when hosted cloud loading fails', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockCloud(page, { status: 503, message: 'Test cloud outage' });
  await page.goto('/', { waitUntil: 'domcontentloaded' });

  await expect(page.locator('#cloud-status')).toContainText('Cloud unavailable. Showing a local backup');
  await expect(page.locator('#loading-skeleton')).toBeHidden();
  await expect(page.locator('#collection-login')).toBeVisible();
  await expect(page.locator('#mobile-more')).toBeHidden();
  await expect(page.locator('#out .tile').first()).toBeHidden();
});
