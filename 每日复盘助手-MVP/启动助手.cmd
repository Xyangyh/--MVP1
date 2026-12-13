@echo off
cd /d "%~dp0"
echo Starting Daily Review at http://localhost:4180
echo Keep this window open. Press Ctrl+C to stop.
node --env-file-if-exists=.env server.mjs
pause
