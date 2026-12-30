const { test, expect } = require('./fixtures');

test('a cat can be added, edited and deleted', async ({ app }) => {
  const { page } = app;
  await app.open({ tab: 'Cats', onboarding: true });
  const cards = page.locator('.cat-card');

  await page.getByRole('button', { name: '+ Add Cat' }).click();
  await page.getByPlaceholder('e.g. Whiskers').fill('Mochi');
  await page.getByPlaceholder('e.g. Persian').fill('Siamese');
  await page.locator('.cat-form').getByRole('button', { name: 'Add Cat' }).click();
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText('Mochi');

  await cards.getByTitle('Edit').click();
  await page.getByPlaceholder('e.g. Whiskers').fill('Mochi Junior');
  await page.getByRole('button', { name: 'Update' }).click();
  await expect(cards).toContainText('Mochi Junior');

  await page.reload(); // proves it was saved, not only shown
  await page.locator('.sidebar-nav').getByRole('button', { name: 'Cats' }).click();
  await expect(cards).toContainText('Mochi Junior');

  page.once('dialog', (dialog) => dialog.accept());
  await cards.getByTitle('Delete').click();
  await expect(page.getByText('No cats registered yet.')).toBeVisible();
});

test('a cat name cannot contain numbers', async ({ app }) => {
  const { page } = app;
  await app.open({ tab: 'Cats', onboarding: true });
  await page.getByRole('button', { name: '+ Add Cat' }).click();
  const name = page.getByPlaceholder('e.g. Whiskers');
  await name.pressSequentially('Mo7chi');
  await expect(name).toHaveValue('Mochi');
});

test('a camera can be added and deleted', async ({ app }) => {
  const { page } = app;
  await app.open({ tab: 'Cameras', onboarding: true });
  await page.locator('.tab-header').getByRole('button', { name: '+ Add Camera' }).click();
  await page.getByPlaceholder('e.g. Living Room').fill('Garden');
  await page.getByPlaceholder(/^rtsp:/).fill('rtsp://camera.invalid/stream1');
  await page.locator('.cam-add-panel').getByRole('button', { name: 'Add Camera' }).click();
  const card = page.locator('.cam-card');
  await expect(card).toContainText('Garden');

  page.once('dialog', (dialog) => dialog.accept());
  await card.getByTitle('Delete').click();
  await expect(page.getByRole('heading', { name: 'No cameras yet' })).toBeVisible();
});

test('a new alert appears live and can be resolved', async ({ app, account }) => {
  const { page } = app;
  const cat = await account.post('/api/cats', { name: 'Mochi', breed: 'Persian' });
  await app.open({ tab: 'Alerts' });
  await expect(page.getByText('No active alerts')).toBeVisible();

  // Sent the way the Python detector does it, while the page is open.
  await account.post('/api/alerts', { catId: cat._id, alertType: 'no_eating', message: 'Mochi has not eaten' });
  const alert = page.locator('.alert-item', { hasText: 'Mochi has not eaten' });
  await expect(alert).toBeVisible();
  await expect(page.locator('.nav-badge')).toHaveText('1');

  await alert.getByRole('button', { name: 'Resolve' }).click();
  await expect(page.getByText('No active alerts')).toBeVisible();
  await expect(page.locator('.nav-badge')).toHaveCount(0);
});

test('View Clip opens the clip without exposing the login', async ({ app, account }) => {
  const { page } = app;
  const cat = await account.post('/api/cats', { name: 'Mochi', breed: 'Persian' });
  await account.post('/api/alerts/demo', { catId: cat._id, clipFile: 'missing.mp4' });
  await app.open({ tab: 'Alerts' });

  const [tab] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByRole('button', { name: 'View Clip' }).click(),
  ]);
  // The test server has no video, so "not found" (not "no token") proves the link was accepted.
  await expect(tab.locator('body')).toContainText('Clip file not found');
  expect(tab.url()).not.toContain(account.token);
});

test('Live Camera shows video, and reconnects after a failure', async ({ app, account }) => {
  const { page } = app;
  await account.post('/api/cameras', { name: 'Garden', source: '1' });
  const links = [];
  await page.route('**/api/streams/*', (route) => {
    links.push(route.request().url());
    return links.length === 1 ? route.abort() : route.continue();
  });
  await app.open({ tab: 'Live Camera', onboarding: true });
  await expect(page.getByText('Reconnecting…')).toBeVisible();

  const video = page.getByRole('img', { name: 'Garden' });
  await expect.poll(() => video.evaluate((img) => img.naturalWidth), { timeout: 15_000 }).toBe(32);
  await expect(page.getByText('Reconnecting…')).toHaveCount(0);
  expect(new Set(links).size).toBeGreaterThan(1); // a retry must not reuse the old link
  expect(links.join()).not.toContain(account.token);
});

test('every page opens without crashing', async ({ app, account }) => {
  const { page } = app;
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const cat = await account.post('/api/cats', { name: 'Mochi', breed: 'Persian' });
  await account.post('/api/monitoring', { catId: cat._id, activity: 'eating', zone: 'Kitchen' });
  await app.open();
  for (const tab of ['Monitor', 'Live Camera', 'Cats', 'Cameras', 'Alerts', 'Reports', 'Settings']) {
    const button = page.locator('.sidebar-nav').getByRole('button', { name: tab, exact: true });
    await button.click();
    await expect(button).toHaveClass(/active/);
    await expect(page.locator('.main')).not.toBeEmpty();
  }
  expect(errors).toEqual([]);
});
