@echo off
chcp 65001 >nul
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\build-windows.ps1"
if %ERRORLEVEL% NEQ 0 (
  echo.
  echo [BLAD] Budowanie instalki zakonczylo sie niepowodzeniem (kod: %ERRORLEVEL%).
  pause
  exit /b %ERRORLEVEL%
)
echo.
echo Nacisnij dowolny klawisz, aby zamknac...
pause >nul
