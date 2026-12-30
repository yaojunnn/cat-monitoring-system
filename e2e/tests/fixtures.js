const base = require('@playwright/test');

const API_URL = 'http://localhost:5100';
let counter = 0;

function newCredentials() {
  const username = `e2e${Date.now()}${++counter}`;
  return { username, email: `${username}@example.com`, password: 'secret123' };
}

// `account` is a fresh user. `app` is the website, already signed in as that user.
const test = base.test.extend({
  account: async ({ request }, use) => {
    const credentials = newCredentials();
    const res = await request.post(`${API_URL}/api/auth/register`, { data: credentials });
    base.expect(res.status()).toBe(201);
    const { token, user } = await res.json();
    const post = async (path, data) => {
      const reply = await request.post(API_URL + path, { data, headers: { Authorization: `Bearer ${token}` } });
      base.expect(reply.ok(), await reply.text()).toBeTruthy();
      return reply.json();
    };
    await use({ ...credentials, token, user, post });
  },
  app: async ({ page, account }, use) => {
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem('cm_remember', '1');
      localStorage.setItem('cm_token', token);
      localStorage.setItem('cm_user', JSON.stringify(user));
    }, { token: account.token, user: account.user });
    await use({
      page,
      async open({ tab, onboarding = false } = {}) {
        await page.goto('/');
        await base.expect(page.locator('.ws-connected')).toBeVisible();
        if (onboarding) await page.getByRole('button', { name: 'Skip for now' }).click();
        if (tab) await page.locator('.sidebar-nav').getByRole('button', { name: tab }).click();
      },
    });
  },
});

module.exports = { test, expect: base.expect, newCredentials };
