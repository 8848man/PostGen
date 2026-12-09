@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo PostGen 검토 화면을 열려면 Node.js 20 이상이 필요합니다.
  echo https://nodejs.org/ko/download 에서 설치한 뒤 이 창을 닫고 바로가기를 다시 실행하세요.
  echo Codex CLI 로그인은 검토 화면을 여는 데 필요하지 않습니다.
  pause
  exit /b 1
)
node "%~dp0scripts\open-review.mjs" %*
if errorlevel 1 (
  echo 검토 화면을 열지 못했습니다. 위 오류를 확인하고 README.md의 '첫 실행 문제 해결'을 참고하세요.
  pause
)
