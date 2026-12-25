@echo off
title Muse Web
cd /d "%~dp0"
if not exist node_modules call npm ci
node server.mjs
if errorlevel 1 pause
