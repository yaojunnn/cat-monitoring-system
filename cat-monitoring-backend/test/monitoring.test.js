const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const { startServer } = require('./helpers/isolated-server');
const { createApi } = require('./helpers/api');

let server, api;
before(async () => { server = await startServer(); api = createApi(server.baseUrl); });
after(() => server?.stop());

const record = (token, catId, activity = 'eating') =>
  api.ok(api.call('POST', '/api/monitoring', { token, body: { catId, activity, zone: 'Kitchen' } }));
const raiseAlert = (token, catId) => api.call('POST', '/api/alerts',
  { token, body: { catId, alertType: 'no_eating', message: 'Mochi has not eaten' } });

test('recorded activity shows up in history, stats and reports', async () => {
  const { token } = await api.newUser();
  const cat = await api.newCat(token);
  await record(token, cat._id, 'eating');
  await record(token, cat._id, 'eating');
  await record(token, cat._id, 'sleeping');

  const history = await api.call('GET', `/api/history/${cat._id}?hours=1`, { token });
  assert.equal(history.body.length, 3);
  const stats = await api.call('GET', `/api/stats/${cat._id}`, { token });
  assert.deepEqual(stats.body.activities, [{ _id: 'eating', count: 2 }, { _id: 'sleeping', count: 1 }]);
  assert.equal((await api.call('GET', `/api/report/${cat._id}?period=daily`, { token })).status, 200);
});

test('an unknown activity is rejected', async () => {
  const { token } = await api.newUser();
  const cat = await api.newCat(token);
  const res = await api.call('POST', '/api/monitoring', { token, body: { catId: cat._id, activity: 'juggling' } });
  assert.equal(res.status, 400);
});

test('every activity the camera reports is saved, without a false alarm', async () => {
  const { token } = await api.newUser();
  const cat = await api.newCat(token);
  const camera = await api.ok(api.call('POST', '/api/cameras', { token, body: { name: 'Hall', source: '0' } }));
  const activities = ['sleeping/sitting', 'eating/drinking', 'grooming/scratching', 'walking', 'playing/fighting'];
  for (const activity of activities) {
    await api.ok(api.call('POST', '/api/monitoring/batch', { token,
      body: { cameraId: camera._id, detections: [{ trackId: 1, catId: cat._id, activity, confidence: 0.9 }] } }));
  }
  const saved = (await api.call('GET', `/api/monitoring/${cat._id}`, { token })).body;
  assert.deepEqual(saved.map((r) => r.activity).sort(), [...activities].sort());
  assert.deepEqual(saved.map((r) => r.alertLevel), activities.map(() => 'normal'));
  assert.deepEqual((await api.call('GET', '/api/alerts?resolved=false', { token })).body, []);
});

test('only the owner can clear history', async () => {
  const owner = await api.newUser('owner');
  const stranger = await api.newUser('stranger');
  const cat = await api.newCat(owner.token);
  await record(owner.token, cat._id);
  assert.equal((await api.call('DELETE', `/api/monitoring/${cat._id}`, { token: stranger.token })).status, 403);
  assert.equal((await api.call('DELETE', `/api/monitoring/${cat._id}`, { token: owner.token })).status, 200);
  assert.deepEqual((await api.call('GET', `/api/monitoring/${cat._id}`, { token: owner.token })).body, []);
});

test('alerts are not duplicated, and only the owner can resolve them', async () => {
  const owner = await api.newUser('owner');
  const stranger = await api.newUser('stranger');
  const cat = await api.newCat(owner.token);
  const alert = (await raiseAlert(owner.token, cat._id)).body;
  assert.equal(alert.severity, 'high');
  assert.equal((await raiseAlert(owner.token, cat._id)).body.skipped, true);

  const resolve = (token) => api.call('POST', `/api/alerts/${alert._id}/resolve`, { token });
  assert.equal((await resolve(stranger.token)).status, 403);
  assert.equal((await resolve(owner.token)).status, 200);
  assert.deepEqual((await api.call('GET', '/api/alerts?resolved=false', { token: owner.token })).body, []);
});

test('live updates reach the owner and nobody else', async () => {
  const owner = await api.newUser('owner');
  const stranger = await api.newUser('stranger');
  const connect = (token) => new Promise((resolve, reject) => {
    const socket = new WebSocket(`${server.baseUrl.replace('http', 'ws')}?token=${token}`);
    socket.messages = [];
    socket.once('error', reject);
    socket.on('message', (raw) => {
      const message = JSON.parse(raw);
      if (message.type === 'connection') resolve(socket); else socket.messages.push(message.type);
    });
  });
  // A reply to a ping proves everything sent before it has arrived.
  const flush = (socket) => new Promise((resolve) => {
    socket.on('message', (raw) => { if (JSON.parse(raw).type === 'pong') resolve(); });
    socket.send('{"type":"ping"}');
  });

  const [ownerSocket, strangerSocket] = await Promise.all([connect(owner.token), connect(stranger.token)]);
  try {
    await api.newCat(owner.token);
    await Promise.all([flush(ownerSocket), flush(strangerSocket)]);
    assert.ok(ownerSocket.messages.includes('cat_added'));
    assert.ok(!strangerSocket.messages.includes('cat_added'));
  } finally {
    ownerSocket.close();
    strangerSocket.close();
  }
});

test('live updates refuse a connection without a valid token', async () => {
  const code = await new Promise((resolve, reject) => {
    const socket = new WebSocket(`${server.baseUrl.replace('http', 'ws')}?token=nope`);
    socket.once('close', resolve);
    socket.once('error', reject);
  });
  assert.equal(code, 1008);
});
