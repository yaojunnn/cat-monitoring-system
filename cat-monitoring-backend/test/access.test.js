// Who may see and change what. These started as real bugs, so keep them passing.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const { startServer, DETECTOR_TOKEN, JWT_SECRET } = require('./helpers/isolated-server');
const { createApi } = require('./helpers/api');

let server, api, owner, stranger, cat, camera;
before(async () => {
  server = await startServer();
  api = createApi(server.baseUrl);
  owner = await api.newUser('owner');
  stranger = await api.newUser('stranger');
  cat = await api.newCat(owner.token);
  camera = await api.ok(api.call('POST', '/api/cameras', { token: owner.token, body: { name: 'Hall', source: '1' } }));
  await api.ok(api.call('POST', '/api/monitoring', { token: owner.token, body: { catId: cat._id, activity: 'eating' } }));
});
after(() => server?.stop());

const denied = async (request) => assert.ok([403, 404].includes((await request).status), `got ${(await request).status}`);

for (const route of ['monitoring', 'history', 'stats', 'report', 'trends', 'alerts']) {
  test(`a stranger cannot read /api/${route}/:catId`, () =>
    denied(api.call('GET', `/api/${route}/${cat._id}`, { token: stranger.token })));
}

test('a stranger cannot add monitoring data to a cat', () =>
  denied(api.call('POST', '/api/monitoring', { token: stranger.token, body: { catId: cat._id, activity: 'idle' } })));

test('a stranger cannot raise an alert for a cat', () =>
  denied(api.call('POST', '/api/alerts',
    { token: stranger.token, body: { catId: cat._id, alertType: 'no_eating', message: 'fake' } })));

test("a stranger cannot read a camera's mappings", () =>
  denied(api.call('GET', `/api/cameras/${camera._id}/mappings`, { token: stranger.token })));

test("a stranger cannot change a camera's mappings", () =>
  denied(api.call('POST', `/api/cameras/${camera._id}/mappings`,
    { token: stranger.token, body: { trackId: 1, catId: cat._id } })));

test('editing a cat cannot move it to another account', async () => {
  const mine = await api.newCat(owner.token, { name: 'Keeper' });
  await api.call('PUT', `/api/cats/${mine._id}`, { token: owner.token, body: { userId: stranger.id } });
  assert.equal((await api.call('GET', `/api/cats/${mine._id}`, { token: owner.token })).status, 200);
});

test('GET /api/cats/with-photos works', async () => {
  assert.equal((await api.call('GET', '/api/cats/with-photos', { token: owner.token })).status, 200);
});

test('a demo alert works without a severity', async () => {
  const res = await api.call('POST', '/api/alerts/demo', { token: owner.token, body: { catId: cat._id } });
  assert.equal(res.status, 201);
});

test('a demo alert accepts "critical", which register_demo_alert.py sends', async () => {
  const res = await api.call('POST', '/api/alerts/demo',
    { token: owner.token, body: { catId: cat._id, severity: 'critical' } });
  assert.equal(res.body.severity, 'high');
});

test('a viewer can read a shared cat but not add to it', async () => {
  const viewer = await api.newUser('viewer');
  const { token: code } = await api.ok(api.call('POST', '/api/share', { token: owner.token, body: { catId: cat._id } }));
  await api.ok(api.call('POST', '/api/share/accept', { token: viewer.token, body: { token: code } }));
  for (const route of ['monitoring', 'history', 'stats', 'report', 'trends', 'alerts']) {
    assert.equal((await api.call('GET', `/api/${route}/${cat._id}`, { token: viewer.token })).status, 200, route);
  }
  await denied(api.call('POST', '/api/monitoring', { token: viewer.token, body: { catId: cat._id, activity: 'idle' } }));
});

test('a share cannot be claimed without knowing its code', async () => {
  await api.ok(api.call('POST', '/api/share', { token: owner.token, body: { catId: cat._id } }));
  const res = await api.call('POST', '/api/share/accept', { token: stranger.token, body: { token: { $ne: null } } });
  assert.equal(res.status, 400);
});

test('a cat or camera cannot change owner through a MongoDB operator', async () => {
  const body = { $set: { userId: stranger.id }, userId: stranger.id };
  await api.call('PUT', `/api/cats/${cat._id}`, { token: owner.token, body });
  await api.call('PUT', `/api/cameras/${camera._id}`, { token: owner.token, body });
  assert.equal((await api.call('GET', `/api/cats/${cat._id}`, { token: owner.token })).status, 200);
  const cameras = await api.call('GET', '/api/cameras', { token: owner.token });
  assert.ok(cameras.body.some((c) => c._id === camera._id));
});

test("a stranger's own camera cannot be used to reach someone else's cat", async () => {
  const as = { token: stranger.token };
  const theirs = await api.ok(api.call('POST', '/api/cameras', { ...as, body: { name: 'Spy', source: '9' } }));
  const catMappings = [{ trackId: 1, catId: cat._id }];
  await denied(api.call('POST', '/api/cameras', { ...as, body: { name: 'Spy 2', source: '8', catMappings } }));
  await denied(api.call('PUT', `/api/cameras/${theirs._id}`, { ...as, body: { catMappings } }));
  await denied(api.call('PUT', `/api/cameras/${theirs._id}`, { ...as, body: { catMappings: catMappings[0] } }));
  await denied(api.call('POST', `/api/cameras/${theirs._id}/mappings`, { ...as, body: catMappings[0] }));
  const batch = await api.call('POST', '/api/monitoring/batch', { ...as,
    body: { cameraId: theirs._id, detections: [{ trackId: 1, catId: cat._id, activity: 'eating', confidence: 0.9 }] } });
  assert.equal(batch.body.created, 0);
});

test("a stranger cannot send detections or notices through someone else's camera", async () => {
  await denied(api.call('POST', '/api/monitoring/batch',
    { token: stranger.token, body: { cameraId: camera._id, detections: [] } }));
  const notice = await api.call('POST', '/api/unmapped-track',
    { token: stranger.token, body: { cameraId: camera._id, trackId: 1 } });
  assert.equal(notice.body.ok, false);
});

test("a stranger cannot analyse a frame as someone else's cat", () =>
  denied(api.call('POST', '/api/analyze-frame', { token: stranger.token, body: { catId: cat._id, frame: 'x' } })));

test('clips are private and cannot point outside the clips folder', async () => {
  const demo = (clipFile) => api.ok(api.call('POST', '/api/alerts/demo',
    { token: owner.token, body: { catId: cat._id, clipFile } }));
  const alert = await demo('../server-with-behavior.js');
  assert.equal(alert.clipPath, 'server-with-behavior.js');
  assert.equal((await api.call('GET', `/api/alerts/${alert._id}/clip`, { token: owner.token })).status, 404);

  const clip = await demo('test.mp4');
  fs.writeFileSync(path.join(server.dir, 'clips', 'test.mp4'), 'clip');
  assert.equal((await api.call('GET', `/api/alerts/${clip._id}/clip`, { token: owner.token })).status, 200);
  await denied(api.call('GET', `/api/alerts/${clip._id}/clip`, { token: stranger.token }));

  // A clip link opens that clip without a login, but is not a login itself.
  await denied(api.call('POST', `/api/alerts/${clip._id}/clip-link`, { token: stranger.token }));
  const link = await api.ok(api.call('POST', `/api/alerts/${clip._id}/clip-link`, { token: owner.token }));
  assert.equal((await api.call('GET', link.path)).status, 200);
  assert.equal((await api.call('GET', `/api/clips/${owner.token}`)).status, 401);
  assert.equal((await api.call('GET', '/api/cats', { token: link.path.split('/').pop() })).status, 401);
  const expired = jwt.sign({ alertId: clip._id }, `${JWT_SECRET}:clip-link`, { expiresIn: -1 });
  assert.equal((await api.call('GET', `/api/clips/${expired}`)).status, 401);
});

test("a viewer sees a shared camera but not its address or password", async () => {
  const viewer = await api.newUser('viewer');
  const shared = await api.newCat(owner.token, { name: 'Shared' });
  const source = 'rtsp://user:pass@camera.invalid/stream1';
  await api.ok(api.call('POST', '/api/cameras', { token: owner.token,
    body: { name: 'Porch', source, catMappings: [{ trackId: 1, catId: shared._id }] } }));
  const { token: code } = await api.ok(api.call('POST', '/api/share', { token: owner.token, body: { catId: shared._id } }));
  await api.ok(api.call('POST', '/api/share/accept', { token: viewer.token, body: { token: code } }));

  const seen = await api.ok(api.call('GET', '/api/live-cameras', { token: viewer.token }));
  assert.deepEqual(seen.map((c) => [c.name, c._role]), [['Porch', 'viewer']]);
  assert.ok(!JSON.stringify(seen).includes('camera.invalid'));
  const own = await api.ok(api.call('GET', '/api/live-cameras', { token: owner.token }));
  assert.ok(own.some((c) => c.source === source));
});

// The camera manager logs in as the owner, or uses the detector token.
for (const [name, auth] of [
  ['the owner', () => ({ token: owner.token })],
  ['the detector token', () => ({ headers: { 'x-detector-token': DETECTOR_TOKEN } })],
]) {
  test(`the camera manager still works with ${name}`, async () => {
    const as = auth();
    await api.ok(api.call('POST', `/api/cameras/${camera._id}/mappings`, { ...as, body: { trackId: 3, catId: cat._id } }));
    const { catMappings } = await api.ok(api.call('GET', `/api/cameras/${camera._id}/mappings`, as));
    assert.deepEqual(catMappings.map((m) => [m.trackId, m.catId._id]), [[3, cat._id]]);
    const batch = await api.ok(api.call('POST', '/api/monitoring/batch', { ...as,
      body: { cameraId: camera._id, detections: [{ trackId: 3, activity: 'eating', confidence: 0.9 }] } }));
    assert.equal(batch.created, 1);
    assert.equal((await api.ok(api.call('POST', '/api/unmapped-track',
      { ...as, body: { cameraId: camera._id, trackId: 7 } }))).ok, true);
    await api.ok(api.call('POST', '/api/alerts', { ...as,
      body: { cameraId: camera._id, catId: cat._id, alertType: 'no_eating', message: 'Not eaten' } }));
  });
}

test('the detector gets only the cats of the camera owner, and can clear old mappings', async () => {
  const detector = { headers: { 'x-detector-token': DETECTOR_TOKEN } };
  const strangersCat = await api.newCat(stranger.token);
  const cats = await api.ok(api.call('GET', `/api/cameras/${camera._id}/cats`, detector));
  assert.ok(cats.some((c) => c._id === cat._id));
  assert.ok(!cats.some((c) => c._id === strangersCat._id));

  const as = { token: stranger.token };
  assert.equal((await api.call('GET', `/api/cameras/${camera._id}/cats`, as)).status, 404);
  assert.equal((await api.call('DELETE', `/api/cameras/${camera._id}/mappings`, as)).status, 404);

  await api.ok(api.call('DELETE', `/api/cameras/${camera._id}/mappings`, detector));
  assert.deepEqual((await api.ok(api.call('GET', `/api/cameras/${camera._id}/mappings`, detector))).catMappings, []);
});

test('the owner can edit and clear camera mappings', async () => {
  const save = (catMappings) => api.ok(api.call('PUT', `/api/cameras/${camera._id}`, { token: owner.token, body: { catMappings } }));
  assert.equal((await save([{ trackId: 1, catId: cat._id }])).catMappings.length, 1);
  assert.equal((await save([])).catMappings.length, 0);
});
