@echo off
setlocal
cd /d "%~dp0"
set RESULT=0

echo Starting the test database...
docker compose -f docker-compose.test.yml up -d --wait
if errorlevel 1 (
  echo Could not start the test database. Is Docker Desktop running?
  exit /b 1
)

echo.
echo === Backend tests ===
pushd cat-monitoring-backend
call npm test
if errorlevel 1 set RESULT=1
popd

echo.
echo === Browser tests ===
pushd e2e
if not exist node_modules call npm ci
call npm test
if errorlevel 1 set RESULT=1
popd

echo.
echo === Flutter tests ===
pushd cat-monitoring-flutter
call flutter test
if errorlevel 1 set RESULT=1
popd

docker compose -f docker-compose.test.yml down
echo.
if %RESULT%==0 (echo ALL TESTS PASSED) else (echo SOME TESTS FAILED - see above)
exit /b %RESULT%
