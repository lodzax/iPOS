@echo off
title Inventory POS - reset administrator password
set "INVENTORY_CONFIG=%ProgramData%\InventoryPOS\config.env"
set "DATA_DIR=%ProgramData%\InventoryPOS\data"
echo.
echo This sets a new password for the "admin" account.
echo You will be asked to change it again at the next sign-in.
echo.
set /p NEW_PASSWORD=New password (at least 8 characters, visible as you type): 
if "%NEW_PASSWORD%"=="" (echo No password entered. & pause & exit /b 1)
"%~dp0..\node\node.exe" "%~dp0..\app\src\reset-admin.js" admin
echo.
pause
