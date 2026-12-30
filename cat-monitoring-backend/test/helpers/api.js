let counter = 0;

function createApi(baseUrl) {
  async function call(method, path, { token, body, headers = {} } = {}) {
    const res = await fetch(baseUrl + path, {
      method,
      headers: {
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...(token && { Authorization: `Bearer ${token}` }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let data = text;
    try { data = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body: data };
  }

  async function ok(request) {
    const res = await request;
    if (res.status >= 300) throw new Error(`Test setup failed: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  }

  async function newUser(prefix = 'user') {
    const username = `${prefix}${++counter}`;
    const credentials = { username, email: `${username}@example.com`, password: 'secret123' };
    const { token, user } = await ok(call('POST', '/api/auth/register', { body: credentials }));
    return { ...credentials, token, id: user.id };
  }

  const newCat = (token, fields = {}) =>
    ok(call('POST', '/api/cats', { token, body: { name: 'Mochi', breed: 'Persian', ...fields } }));

  return { call, ok, newUser, newCat };
}

module.exports = { createApi };
