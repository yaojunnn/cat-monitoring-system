const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { startServer, JWT_SECRET } = require('./helpers/isolated-server');
const { createApi } = require('./helpers/api');

let server, api;
before(async () => { server = await startServer(); api = createApi(server.baseUrl); });
after(() => server?.stop());

const register = (body) => api.call('POST', '/api/auth/register', { body });
const login = (identifier, password) => api.call('POST', '/api/auth/login', { body: { identifier, password } });

test('registering returns a working token and never the password', async () => {
  const res = await register({ username: 'alice', email: 'alice@example.com', password: 'secret123' });
  assert.equal(res.status, 201);
  assert.deepEqual(Object.keys(res.body.user).sort(), ['email', 'id', 'username']);

  const me = await api.call('GET', '/api/auth/me', { token: res.body.token });
  assert.equal(me.status, 200);
  assert.equal(me.body.username, 'alice');
  assert.equal(me.body.password, undefined);
});

test('registering rejects missing fields, short passwords and duplicates', async () => {
  assert.equal((await register({ username: 'x' })).status, 400);
  assert.equal((await register({ username: 'x', email: 'x@example.com', password: '12345' })).status, 400);
  const user = await api.newUser();
  assert.equal((await register({ ...user, email: 'different@example.com' })).status, 400);
  assert.equal((await register({ ...user, username: 'different' })).status, 400);
});

test('login works with a username or an email', async () => {
  const user = await api.newUser();
  for (const identifier of [user.username, user.email]) {
    const res = await login(identifier, user.password);
    assert.equal(res.status, 200);
    assert.ok(res.body.token);
  }
});

test('a wrong password and an unknown user get the same answer', async () => {
  const user = await api.newUser();
  const wrong = await login(user.username, 'not-the-password');
  const unknown = await login('nobody-here', 'not-the-password');
  assert.equal(wrong.status, 401);
  assert.deepEqual(wrong, unknown);
});

test('protected routes reject missing, forged and expired tokens', async () => {
  const user = await api.newUser();
  const tokens = {
    missing: undefined,
    garbage: 'not-a-token',
    forged: jwt.sign({ id: user.id }, 'wrong-secret'),
    expired: jwt.sign({ id: user.id }, JWT_SECRET, { expiresIn: -1 }),
  };
  for (const [kind, token] of Object.entries(tokens)) {
    for (const path of ['/api/auth/me', '/api/cats', '/api/cameras', '/api/alerts']) {
      assert.equal((await api.call('GET', path, { token })).status, 401, `${kind} token on ${path}`);
    }
  }
});

test('changing a password needs the current one', async () => {
  const user = await api.newUser();
  const change = (currentPassword) => api.call('PUT', '/api/auth/profile',
    { token: user.token, body: { currentPassword, newPassword: 'newsecret456' } });
  assert.equal((await change(undefined)).status, 400);
  assert.equal((await change('wrong')).status, 401);
  assert.equal((await change(user.password)).status, 200);
  assert.equal((await login(user.username, user.password)).status, 401);
  assert.equal((await login(user.username, 'newsecret456')).status, 200);
});

// Keep last: it uses up this server's login allowance.
test('repeated login attempts are blocked', async () => {
  const statuses = [];
  for (let i = 0; i < 11; i++) statuses.push((await login('nobody-here', 'guess')).status);
  assert.equal(statuses.at(-1), 429);
});
