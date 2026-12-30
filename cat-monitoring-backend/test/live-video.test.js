const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { startServer, JWT_SECRET } = require('./helpers/isolated-server');
const { startFakeCamera, JPEG } = require('./helpers/fake-camera');
const { createApi } = require('./helpers/api');

let video, server, api, owner, viewer, stranger, camera;
before(async () => {
  video = await startFakeCamera();
  server = await startServer({ streamBase: video.url });
  api = createApi(server.baseUrl);
  [owner, viewer, stranger] = [await api.newUser('owner'), await api.newUser('viewer'), await api.newUser('stranger')];
  const cat = await api.newCat(owner.token);
  camera = await api.ok(api.call('POST', '/api/cameras',
    { token: owner.token, body: { name: 'Hall', source: '1', catMappings: [{ trackId: 1, catId: cat._id }] } }));
  const { token: code } = await api.ok(api.call('POST', '/api/share', { token: owner.token, body: { catId: cat._id } }));
  await api.ok(api.call('POST', '/api/share/accept', { token: viewer.token, body: { token: code } }));
});
after(async () => { await server?.stop(); await video?.stop(); });

const getLink = (user) => api.call('POST', `/api/live/${camera._id}/stream-link`, { token: user.token });

for (const role of ['owner', 'viewer']) {
  test(`the ${role} can watch live video, and leaving stops it`, { timeout: 10000 }, async () => {
    const { path } = await api.ok(getLink(role === 'owner' ? owner : viewer));
    const leave = new AbortController();
    const res = await fetch(server.baseUrl + path, { signal: leave.signal });
    assert.equal(res.headers.get('content-type'), 'multipart/x-mixed-replace; boundary=frame');
    const reader = res.body.getReader();
    let received = Buffer.alloc(0);
    while (received.length < JPEG.length * 5) received = Buffer.concat([received, (await reader.read()).value]);
    assert.ok(received.includes(JPEG));

    leave.abort();
    while (video.viewers.size > 0) await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

test('a stranger cannot get a video link or a snapshot', async () => {
  assert.equal((await getLink(stranger)).status, 404);
  assert.equal((await api.call('GET', `/api/live/${camera._id}/snapshot`, { token: stranger.token })).status, 403);
});

test('a video link expires and is not a login, and a login is not a video link', async () => {
  const { path } = await api.ok(getLink(owner));
  assert.equal((await api.call('GET', '/api/cats', { token: path.split('/').pop() })).status, 401);
  assert.equal((await api.call('GET', `/api/streams/${owner.token}`)).status, 401);
  const expired = jwt.sign({ cameraId: camera._id }, `${JWT_SECRET}:stream-link`, { expiresIn: -1 });
  assert.equal((await api.call('GET', `/api/streams/${expired}`)).status, 401);
});

test('the phone app can load snapshots', async () => {
  const res = await fetch(`${server.baseUrl}/api/live/${camera._id}/snapshot`, { headers: { Authorization: `Bearer ${owner.token}` } });
  assert.equal(res.status, 200);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), JPEG);
});

test('a camera manager that is switched off gives a clear error', async () => {
  const offline = await startServer();
  try {
    const key = jwt.sign({ cameraId: camera._id }, `${JWT_SECRET}:stream-link`, { expiresIn: '1m' });
    assert.equal((await fetch(`${offline.baseUrl}/api/streams/${key}`)).status, 502);
  } finally { await offline.stop(); }
});
