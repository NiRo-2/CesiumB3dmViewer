@echo off
setlocal EnableExtensions EnableDelayedExpansion

cd /d "%~dp0"

REM =========================================================
REM [1/7] Check for Node.js
REM =========================================================
echo [1/7] Checking for Node.js...
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Please download it from https://nodejs.org and re-run this script.
  pause
  exit /b 1
)

REM =========================================================
REM [2/7] Check for npm
REM =========================================================
echo [2/7] Checking for npm...
where npm >nul 2>nul
if errorlevel 1 (
  echo npm is not installed. Please download it from https://nodejs.org and re-run this script.
  pause
  exit /b 1
)

REM =========================================================
REM [3/7] Check for serve (install if missing)
REM =========================================================
echo [3/7] Checking for serve...
call npx serve --version >nul 2>nul
if errorlevel 1 (
  echo serve is not available yet. Installing it globally now...
  call npm install -g serve
  if errorlevel 1 (
    echo Failed to install serve globally. Please check your Node/npm installation and permissions, then re-run.
    pause
    exit /b 1
  )
)

REM =========================================================
REM [4/7] Check for .env file
REM =========================================================
echo [4/7] Checking for .env file...
if not exist ".env" (
  copy /Y ".env.example" ".env" >nul
  echo A .env file has been created. Please open it and add your Cesium Ion token, then re-run this script.
  start "" notepad ".env"
  pause
  exit /b 0
)

REM =========================================================
REM [5/7] Check if token is still placeholder
REM =========================================================
echo [5/7] Checking Cesium Ion token...
set "CESIUM_ION_TOKEN="
for /f "usebackq tokens=1,* delims==" %%A in (`findstr /R /C:"CESIUM_ION_TOKEN[ ]*=" ".env"`) do (
  set "CESIUM_ION_TOKEN=%%~B"
)

for /f "tokens=* delims= " %%T in ("!CESIUM_ION_TOKEN!") do set "CESIUM_ION_TOKEN=%%T"

if "!CESIUM_ION_TOKEN:~0,1!"=="^"" if "!CESIUM_ION_TOKEN:~-1!"=="^"" set "CESIUM_ION_TOKEN=!CESIUM_ION_TOKEN:~1,-1!"

if /I "!CESIUM_ION_TOKEN!"=="YOUR_TOKEN_HERE" (
  echo Your Cesium Ion token is still set to YOUR_TOKEN_HERE in .env.
  echo Please replace it with your real token, save the file, and run this script again.
  start "" notepad ".env"
  pause
  exit /b 0
)

if "!CESIUM_ION_TOKEN!"=="" (
  echo Could not read CESIUM_ION_TOKEN from .env.
  echo Expected format: CESIUM_ION_TOKEN=your_token_value
  echo Please set CESIUM_ION_TOKEN in .env and re-run this script.
  start "" notepad ".env"
  pause
  exit /b 1
)

REM =========================================================
REM [6/7] Check for tileset.json
REM =========================================================
echo [6/7] Checking for tiles\tileset.json...
if not exist "tiles\tileset.json" (
  echo No tileset.json found in the tiles/ folder. Copy your .b3dm files and tileset.json there, then re-run.
  pause
  exit /b 1
)

REM =========================================================
REM [7/7] Generate config.js, open browser, and start server
REM =========================================================
echo [7/7] Starting local server...
(
  echo window.APP_CONFIG = {
  echo   CESIUM_ION_TOKEN: "!CESIUM_ION_TOKEN!"
  echo };
) > "config.js"

start "" "http://localhost:8080"
call npx serve . -p 8080 --no-clipboard

endlocal
