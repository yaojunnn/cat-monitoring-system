@echo off
title Cat Monitor — Backend + Cloudflare Tunnel

echo Starting Cat Monitor backend...
start "Cat Monitor Backend" cmd /k "node server-with-behavior.js"

timeout /t 2 /noisy >nul

echo Starting Cloudflare tunnel...
echo.
echo ============================================================
echo  Copy the https://xxxx.trycloudflare.com URL below
echo  and paste it into: App ^> Settings ^> Server Connection
echo ============================================================
echo.
"C:\Program Files (x86)\cloudflared\cloudflared.exe" tunnel --url http://localhost:5000
