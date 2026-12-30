const { defineConfig } = require('@playwright/test');

const API_URL = 'http://localhost:5100';
const APP_URL = 'http://localhost:3100';

module.exports = defineConfig({
  testDir: './tests',
  workers: 1, // the tests share one server
  forbidOnly: !!process.env.CI,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: APP_URL,
    channel: process.env.BROWSER_CHANNEL || 'chrome', // the installed Chrome, so no browser download
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  // Never reuse a running server: it could be the real one, connected to real data.
  webServer: [
    {
      command: 'node test/serve.js',
      cwd: '../cat-monitoring-backend',
      url: `${API_URL}/health`,
      env: { PORT: '5100', CORS_ORIGIN: APP_URL },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: 'npm start',
      cwd: '../cat-monitoring-frontend',
      url: APP_URL,
      env: { PORT: '3100', BROWSER: 'none', REACT_APP_API_URL: API_URL, REACT_APP_WS_URL: 'ws://localhost:5100' },
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
