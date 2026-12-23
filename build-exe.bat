@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 가 필요합니다. https://nodejs.org 에서 LTS 를 설치한 뒤 다시 실행하세요.
  pause
  exit /b 1
)
call npm install || goto fail
call npm run build || goto fail
echo.
echo 완료! dist 폴더에 exe 가 있습니다.
start "" dist
pause
exit /b 0
:fail
echo.
echo 실패했습니다. 이 창의 내용을 복사해 두세요.
pause
exit /b 1
