const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, DETECTOR_TOKEN } = require('./helpers/isolated-server');
const { createApi } = require('./helpers/api');

let server, api;
before(async () => { server = await startServer(); api = createApi(server.baseUrl); });
after(() => server?.stop());

test('a cat can be added, viewed, updated and deleted', async () => {
  const { token } = await api.newUser();
  const cat = await api.newCat(token, { name: 'Luna' });
  assert.equal(cat.status, 'active');
  assert.equal(cat.alertThresholds.noEatingHours, 12);

  const list = await api.call('GET', '/api/cats', { token });
  assert.deepEqual(list.body.map((c) => [c.name, c._role]), [['Luna', 'owner']]);

  const updated = await api.call('PUT', `/api/cats/${cat._id}`, { token, body: { location: 'Garden' } });
  assert.equal(updated.body.location, 'Garden');
  assert.equal(updated.body.name, 'Luna');

  assert.equal((await api.call('DELETE', `/api/cats/${cat._id}`, { token })).status, 200);
  assert.equal((await api.call('GET', `/api/cats/${cat._id}`, { token })).status, 404);
});

test('a cat needs a name and a valid status', async () => {
  const { token } = await api.newUser();
  for (const body of [{ breed: 'Persian' }, { name: 'Luna', status: 'flying' }]) {
    assert.equal((await api.call('POST', '/api/cats', { token, body })).status, 400);
  }
});

test('two cats can both leave the microchip ID blank', async () => {
  const { token } = await api.newUser();
  // The website sends '' and the phone app sends null
  for (const blank of ['', null]) {
    const one = await api.newCat(token, { name: 'One', microchipId: blank });
    const two = await api.newCat(token, { name: 'Two', microchipId: blank });
    for (const cat of [one, two]) {
      const res = await api.call('PUT', `/api/cats/${cat._id}`, { token, body: { age: 3, microchipId: blank } });
      assert.equal(res.status, 200);
      assert.equal(res.body.age, 3);
    }
  }
});

test('a microchip ID can be removed', async () => {
  const { token } = await api.newUser();
  const cat = await api.newCat(token, { microchipId: 'CHIP-1' });
  const res = await api.call('PUT', `/api/cats/${cat._id}`, { token, body: { microchipId: null } });
  assert.equal(res.body.microchipId, undefined);
});

test("a user cannot list, view, edit or delete another user's cat", async () => {
  const owner = await api.newUser('owner');
  const stranger = await api.newUser('stranger');
  const cat = await api.newCat(owner.token);
  const as = { token: stranger.token };
  assert.deepEqual((await api.call('GET', '/api/cats', as)).body, []);
  assert.equal((await api.call('GET', `/api/cats/${cat._id}`, as)).status, 404);
  assert.equal((await api.call('PUT', `/api/cats/${cat._id}`, { ...as, body: { name: 'Stolen' } })).status, 404);
  assert.equal((await api.call('DELETE', `/api/cats/${cat._id}`, as)).status, 404);
  assert.equal((await api.call('GET', `/api/cats/${cat._id}`, { token: owner.token })).body.name, 'Mochi');
});

test('a new cat always belongs to the person who added it', async () => {
  const owner = await api.newUser('owner');
  const other = await api.newUser('other');
  const cat = await api.newCat(owner.token, { userId: other.id });
  assert.equal(cat.userId, owner.id);
});

test('sharing gives view access, and revoking removes it', async () => {
  const owner = await api.newUser('owner');
  const viewer = await api.newUser('viewer');
  const cat = await api.newCat(owner.token);
  const { token: code, share } = await api.ok(api.call('POST', '/api/share',
    { token: owner.token, body: { catId: cat._id, viewerEmail: viewer.email } }));

  const accept = await api.call('POST', '/api/share/accept', { token: viewer.token, body: { token: code } });
  assert.equal(accept.status, 200);
  const shared = await api.call('GET', '/api/cats', { token: viewer.token });
  assert.deepEqual(shared.body.map((c) => c._role), ['viewer']);
  assert.equal((await api.call('DELETE', `/api/cats/${cat._id}`, { token: viewer.token })).status, 404);

  await api.ok(api.call('DELETE', `/api/share/${share._id}`, { token: owner.token }));
  assert.deepEqual((await api.call('GET', '/api/cats', { token: viewer.token })).body, []);
});

test('cameras are private, and each source can only be used once', async () => {
  const owner = await api.newUser('owner');
  const stranger = await api.newUser('stranger');
  const body = { name: 'Garden', source: 'rtsp://camera.invalid/stream1' };
  const camera = await api.ok(api.call('POST', '/api/cameras', { token: owner.token, body }));
  assert.equal((await api.call('POST', '/api/cameras', { token: owner.token, body })).status, 400);
  assert.deepEqual((await api.call('GET', '/api/cameras', { token: stranger.token })).body, []);
  assert.equal((await api.call('DELETE', `/api/cameras/${camera._id}`, { token: stranger.token })).status, 404);
  assert.equal((await api.call('DELETE', `/api/cameras/${camera._id}`, { token: owner.token })).status, 200);
});

test('the detector token opens the camera list, and a wrong one does not', async () => {
  const get = (value) => api.call('GET', '/api/cameras', { headers: { 'x-detector-token': value } });
  assert.equal((await get(DETECTOR_TOKEN)).status, 200);
  assert.equal((await get('wrong')).status, 401);
});
