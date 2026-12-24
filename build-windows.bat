@echo off
chcp 65001 >nul
echo ============================================
echo   DeskBox 桌面收纳盒 - Windows 一键打包脚本
echo ============================================
echo.

where node >nul 2>nul
if %errorlevel% neq 0 (
  echo [错误] 未检测到 Node.js，请先安装 Node.js 18+ : https://nodejs.org/
  pause
  exit /b 1
)

echo [1/2] 正在安装依赖...
call npm install
if %errorlevel% neq 0 (
  echo [错误] 依赖安装失败，请检查网络连接。
  pause
  exit /b 1
)

echo.
echo [2/2] 正在打包 Windows 便携版与安装包 (.exe)...
call npm run build:win
if %errorlevel% neq 0 (
  echo [错误] 打包失败。
  pause
  exit /b 1
)

echo.
echo ============================================
echo   打包完成！请打开 dist 文件夹查看 .exe 文件
echo ============================================
explorer dist
pause
