const { test, expect, newCredentials } = require('./fixtures');

const submit = (page) => page.locator('.login-submit-btn').click();

async function signIn(page, identifier, password) {
  await page.goto('/');
  await page.getByPlaceholder('Username or email').fill(identifier);
  await page.getByPlaceholder('Your password').fill(password);
  await submit(page);
}

test('a new user can create an account and sees the welcome guide', async ({ page }) => {
  const user = newCredentials();
  await page.goto('/');
  await page.locator('.login-tabs').getByRole('button', { name: 'Create Account' }).click();
  await page.getByPlaceholder('e.g. johndoe').fill(user.username);
  await page.getByPlaceholder('you@example.com').fill(user.email);
  await page.getByPlaceholder('Min 6 characters').fill(user.password);
  await submit(page);
  await expect(page.getByRole('heading', { name: 'Welcome to CatMon!' })).toBeVisible();
  await expect(page.locator('.sidebar-user')).toContainText(user.username);
});

test('a user can sign in, stay signed in after a refresh, and log out', async ({ page, account }) => {
  await signIn(page, account.username, account.password);
  await expect(page.locator('.sidebar-user')).toContainText(account.username);
  await page.reload();
  await expect(page.locator('.sidebar-user')).toContainText(account.username);
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await page.getByTitle('Logout').click();
  await expect(page.getByPlaceholder('Your password')).toBeVisible();
});

test('a wrong password shows an error', async ({ page, account }) => {
  await signIn(page, account.username, 'wrong-password');
  await expect(page.locator('.login-error')).toContainText('Invalid username/email or password');
  await expect(page.locator('.sidebar')).toHaveCount(0);
});

test('a short password is refused when registering', async ({ page }) => {
  const user = newCredentials();
  await page.goto('/');
  await page.locator('.login-tabs').getByRole('button', { name: 'Create Account' }).click();
  await page.getByPlaceholder('e.g. johndoe').fill(user.username);
  await page.getByPlaceholder('you@example.com').fill(user.email);
  await page.getByPlaceholder('Min 6 characters').fill('123');
  await submit(page);
  await expect(page.locator('.login-error')).toContainText('at least 6 characters');
});
