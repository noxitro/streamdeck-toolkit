@echo off
rem Signs the GitHub CLI in with the "user" scope that billing data needs. Usage Deck opens this in a console
rem window when a GitHub key that needs a login is pressed; it can also be double-clicked.
rem   github-login.bat login     sign in (no token, or the token was rejected)
rem   github-login.bat refresh   add the user scope to the existing login
rem   github-login.bat           refresh if gh is signed in, login otherwise
rem Keep this file ASCII: the on-screen text comes from the plugin (USAGE_DECK_MSG_*) in Stream Deck's language.
rem gh runs through "cmd /d /c": found the way cmd finds it (a quoted PATH entry works), and a gh.cmd wrapper
rem returns here instead of ending this script.
setlocal EnableExtensions EnableDelayedExpansion
title Usage Deck - GitHub

if not defined USAGE_DECK_MSG_INTRO set "USAGE_DECK_MSG_INTRO=Signing the GitHub CLI in with the user scope. Enter the code shown below in the browser."
if not defined USAGE_DECK_MSG_MISSING set "USAGE_DECK_MSG_MISSING=The GitHub CLI (gh) is not installed. Install it, or enter a personal access token in the key's settings."
if not defined USAGE_DECK_MSG_FAILED set "USAGE_DECK_MSG_FAILED=Sign-in did not finish. Close this window and press the key to try again."
if not defined USAGE_DECK_MSG_DONE set "USAGE_DECK_MSG_DONE=Signed in. The key updates when this window closes."

cmd /d /c gh --version >nul 2>nul
if !errorlevel! neq 0 (
	echo !USAGE_DECK_MSG_MISSING!
	echo https://cli.github.com/
	echo.
	pause
	exit /b 1
)

set "MODE=%~1"
if not defined MODE (
	cmd /d /c gh auth token -h github.com >nul 2>nul
	if !errorlevel! neq 0 (set "MODE=login") else (set "MODE=refresh")
)

echo !USAGE_DECK_MSG_INTRO!
echo.
if /i "!MODE!"=="refresh" (
	cmd /d /c gh auth refresh -h github.com -s user
) else (
	cmd /d /c gh auth login -h github.com -s user -w
)
rem Any non-zero code fails, negative ones too (a crash, Ctrl+Break): "if errorlevel 1" would miss those.
if !errorlevel! neq 0 goto failed

echo.
echo !USAGE_DECK_MSG_DONE!
rem By full path: with Git's tools on PATH, "timeout" can be another program.
"%SystemRoot%\System32\timeout.exe" /t 3 /nobreak >nul
exit /b 0

:failed
echo.
echo !USAGE_DECK_MSG_FAILED!
echo.
pause
exit /b 1
