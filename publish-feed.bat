@echo off
rem Backup: build the hackathon feed on this PC (needs RSSHub running, e.g. via start.bat) and upload it.
cd /d "%~dp0"
git pull --rebase
node scripts\build-feed.js || goto :eof
git add docs
git diff --cached --quiet && (echo No new posts. & goto :eof)
git commit -m "Update hackathon feed (from PC)"
git push
