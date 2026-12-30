// Runs the real server from a temporary folder, so tests cannot touch your .env,
// Atlas data, clips, backups, go2rtc or the camera manager.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const mongoose = require('mongoose');

const BACKEND_DIR = path.join(__dirname, '..', '..');
const SERVER_FILES = ['server-with-behavior.js', 'vision-analyzer.js', 'fcm.js'];
const JWT_SECRET = 'test-only-secret';
const DETECTOR_TOKEN = 'test-detector-token';

function databaseUri(name) {
  const base = process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27018';
  const url = new URL(base);
  if (url.protocol !== 'mongodb:' || !['localhost', '127.0.0.1'].includes(url.hostname)) {
    throw new Error('Tests only run against a local database. Check TEST_MONGODB_URI.');
  }
  return `${base.replace(/\/+$/, '')}/${name}`;
}

async function withDatabase(uri, action) {
  let connection;
  try {
    connection = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 5000 }).asPromise();
  } catch (err) {
    throw new Error(`No test database (${err.message}). Start it with: docker compose -f docker-compose.test.yml up -d --wait`);
  }
  try { return await action(connection); } finally { await connection.close(); }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer().once('error', reject);
    probe.listen(0, () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  });
}

async function startServer({ port, dbName, corsOrigin = 'http://localhost:3000', streamBase = 'http://127.0.0.1:9' } = {}) {
  port = port || await freePort();
  dbName = dbName || `catmon_test_${process.pid}_${Date.now()}`;
  const uri = databaseUri(dbName);
  await withDatabase(uri, (db) => db.dropDatabase());

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'catmon-test-'));
  const dir = path.join(root, 'backend');
  fs.mkdirSync(dir);
  SERVER_FILES.forEach((file) => fs.copyFileSync(path.join(BACKEND_DIR, file), path.join(dir, file)));

  const env = { ...process.env };
  for (const key of ['ANTHROPIC_API_KEY', 'SMTP_USER', 'SMTP_PASS', 'FCM_ENABLED']) delete env[key];
  Object.assign(env, {
    PORT: String(port), MONGODB_URI: uri, JWT_SECRET, DETECTOR_TOKEN,
    CORS_ORIGIN: corsOrigin, NODE_PATH: path.join(BACKEND_DIR, 'node_modules'),
    GO2RTC_URL: 'http://127.0.0.1:9', STREAM_BASE: streamBase,
  });

  let output = '';
  const child = spawn(process.execPath, ['server-with-behavior.js'], { cwd: dir, env });
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });

  async function stop() {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill();
      await exited;
    }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    await withDatabase(uri, (db) => db.dropDatabase());
  }

  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20000;
  for (;;) {
    if (child.exitCode !== null) break;
    const health = await fetch(`${baseUrl}/health`).then((r) => r.json()).catch(() => null);
    if (health?.db === 'connected') return { baseUrl, port, dir, stop };
    if (Date.now() > deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await stop();
  throw new Error(`Test server did not start:\n${output}`);
}

module.exports = { startServer, JWT_SECRET, DETECTOR_TOKEN };
