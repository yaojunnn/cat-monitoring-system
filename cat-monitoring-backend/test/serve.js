// Starts the isolated server for the browser tests in /e2e.
const { startServer } = require('./helpers/isolated-server');
const { startFakeCamera } = require('./helpers/fake-camera');

startFakeCamera()
  .then((camera) => startServer({
    port: Number(process.env.PORT) || 5100, dbName: 'catmon_e2e', corsOrigin: process.env.CORS_ORIGIN, streamBase: camera.url,
  }))
  .then(({ baseUrl, stop }) => {
    console.log(`Isolated test server on ${baseUrl}`);
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop().finally(() => process.exit(0)));
  })
  .catch((err) => { console.error(err.message); process.exit(1); });
