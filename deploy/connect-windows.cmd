@echo off
setlocal
rem Configure the shop-example alias in your private OpenSSH config first.
rem Verify the host fingerprint independently and add it to known_hosts.
echo Open http://127.0.0.1:18000/ after login. Keep this window open.
ssh.exe -N -T -o StrictHostKeyChecking=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -L 127.0.0.1:18000:127.0.0.1:8000 shop-example
if errorlevel 1 pause
