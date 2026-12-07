@echo off
rem Signs the Claude Code CLI in to claude.ai. Usage Deck opens this in a console window when a signed-out
rem Claude key is pressed; it can also be double-clicked.
rem Not named claude.bat: cmd looks in the current folder first, so "claude" below would run this file again.
rem Keep this file ASCII: the on-screen text comes from the plugin (USAGE_DECK_MSG_*) in Stream Deck's language.
setlocal EnableExtensions EnableDelayedExpansion
title Usage Deck - Claude

if not defined USAGE_DECK_MSG_INTRO set "USAGE_DECK_MSG_INTRO=Signing the Claude Code CLI in to claude.ai. Finish in the browser that opens."
if not defined USAGE_DECK_MSG_FAILED set "USAGE_DECK_MSG_FAILED=Sign-in did not finish. Close this window and press the key to try again."
if not defined USAGE_DECK_MSG_DONE set "USAGE_DECK_MSG_DONE=Signed in. The key updates when this window closes."

echo !USAGE_DECK_MSG_INTRO!
echo.
if defined USAGE_DECK_CLAUDE (
	rem From the plugin: the same executable its usage polls run.
	"!USAGE_DECK_CLAUDE!" auth login --claudeai
) else (
	rem Double-clicked: whatever "claude" is on PATH. Through cmd, because npm's claude.cmd would not return here.
	cmd /d /c claude auth login --claudeai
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
