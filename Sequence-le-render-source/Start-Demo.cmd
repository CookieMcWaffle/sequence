@echo off
setlocal
cd /d "%~dp0"

set "SEQUENCE_NODE=node.exe"
where node.exe >nul 2>&1
if errorlevel 1 set "SEQUENCE_NODE=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"

"%SEQUENCE_NODE%" -e "process.exit(Number(process.versions.node.split('.')[0]) < 24 ? 1 : 0)" >nul 2>&1
if errorlevel 1 (
  echo Sequence.le needs Node.js 24 or later. Install it and run this file again.
  exit /b 1
)

if not "%~1"=="" (
  set "DATABASE_PATH=data/demo.sqlite"
  "%SEQUENCE_NODE%" manage.mjs "%~1" "%~2"
  exit /b
)

"%SEQUENCE_NODE%" server.mjs --demo
