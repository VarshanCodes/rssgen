@echo off
cd /d "%~dp0"
if not exist node_modules call npm install

rem Start RSSHub (used for Instagram) in its own window, if it is installed next to this folder.
set RSSHUB_DIR=%~dp0..\RSSHub
if exist "%RSSHUB_DIR%\dist\index.mjs" (
  start "RSSHub" /d "%RSSHUB_DIR%" cmd /k ""%RSSHUB_DIR%\.node26\node.exe" --env-file=.env --max-http-header-size=32768 dist\index.mjs"
)

start "" http://localhost:3000
npm start
