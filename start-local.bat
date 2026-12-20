@echo off
chcp 65001 >nul
cd /d "%~dp0"
title LIMS - Local
node --disable-warning=ExperimentalWarning server\server.js
pause
