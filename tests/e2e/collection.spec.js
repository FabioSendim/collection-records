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
  await page.locator('#sort').selectOption('score');
  await page.locator('#dir').click();
  await page.locator('#vcd').click();
  await expect(page.locator('#sort')).toHaveValue('added');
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
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('fs-state-v4')).mediaSort.cd.sort)).toBe('title');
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
  await page.locator('#reset-filters-btn').click();
  await expect(page.locator('#out .cd-item')).toHaveCount(cdCount);

  await page.locator('#vgrid').click();
  await expect(page.locator('#out .tile')).toHaveCount(initialCount);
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

test('responsive header stays compact with visible artwork and restores desktop controls', async ({ page }) => {
  await mockCloud(page);
  await openCollection(page);
  for (const width of [320, 390, 600, 601, 768, 900, 1152, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(() => page.locator('#mobile-more').evaluate(el => el.hidden)).toBe(width > 600);
    const layout = await page.evaluate(() => {
      const title = document.querySelector('.record-shop h1'), range = document.createRange();
      const theme = document.querySelector('#theme'), themeIcon = theme.querySelector('svg');
      range.selectNodeContents(title);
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
        themeIconHeight: themeIcon.getBoundingClientRect().height
      };
    });
    expect(layout.overflow).toBe(false);
    await expect(page.locator('.record-shop-shelf svg')).toBeVisible();
    if (width <= 600) {
      expect(layout.headerHeight).toBeLessThanOrEqual(230);
      expect(layout.toolbarHeight).toBeLessThanOrEqual(135);
      expect(layout.titleRight).toBeLessThanOrEqual(layout.artLeft);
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
      await expect(page.locator('.listening-row #queue-btn')).toBeVisible();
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
