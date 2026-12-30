// Starts the isolated server and fake camera for the browser tests and the Flutter tests.
const { startServer } = require('./helpers/isolated-server');
const { startFakeCamera } = require('./helpers/fake-camera');

startFakeCamera()
  .then((camera) => startServer({
    port: Number(process.env.PORT) || 5100, dbName: process.env.TEST_DB_NAME || 'catmon_e2e', corsOrigin: process.env.CORS_ORIGIN, streamBase: camera.url,
  }))
  .then(({ baseUrl, stop }) => {
    console.log(`Isolated test server on ${baseUrl}`);
    const shutDown = () => stop().finally(() => process.exit(0));
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, shutDown);
    // Windows has no clean way to signal a process, so the Flutter tests close stdin instead.
    if (process.env.STOP_ON_STDIN_END) process.stdin.on('end', shutDown).resume();
  })
  .catch((err) => { console.error(err.message); process.exit(1); });
