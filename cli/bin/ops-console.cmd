@echo off
rem Runs the bundled Node from this version's folder; the system Node is never used.
setlocal
for %%I in ("%~dp0..") do set "root=%%~fI" & set "here=%%~nxI"
rem Reached through the `current` junction or straight from versions\<version>: the install folder holds both.
if /i "%here%"=="current" (for %%I in ("%root%\..") do set "install=%%~fI") else (for %%I in ("%root%\..\..") do set "install=%%~fI")
set "node=%root%\node\node.exe"
rem Keychain calls that wait for a password hold a thread each; the pool must outlast a few of them.
if not defined UV_THREADPOOL_SIZE set "UV_THREADPOOL_SIZE=16"
set "command=%~1"
if /i "%command%"=="daemon" goto daemon
if /i "%command%"=="mcp-exec" goto helper
if /i "%command%"=="google-mcp" goto helper
if /i "%command%"=="hosted-mcp" goto helper
if /i "%command%"=="console-mcp" goto helper
rem cmd reads a running batch file line by line, by offset: each Node runs with its `exit /b` on one line, so an update
rem or uninstall that replaces this file meanwhile leaves no stray text to run. A bare `exit /b` there returns 0, and
rem %errorlevel% would expand before Node runs: `call` expands the doubled %% once Node has exited, giving its code.
"%node%" "%root%\cli\ops-console.js" %* & call exit /b %%errorlevel%%

:daemon
if not defined NODE_COMPILE_CACHE set "NODE_COMPILE_CACHE=%install%\compile-cache"
"%node%" "%root%\app\main.js" & call exit /b %%errorlevel%%

rem The helpers hold Keychain secrets: no loader variable a caller set may run code of its own beside them.
rem ops-console-helper.mjs runs app\<helper>.js with the arguments after the helper's name, which cmd cannot drop
rem without parsing them again.
:helper
set "NODE_OPTIONS="
set "NODE_PATH="
"%node%" "%~dp0ops-console-helper.mjs" %* & call exit /b %%errorlevel%%
