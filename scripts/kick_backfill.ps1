# Keeps the Kick caption backfill (scripts/kick_captions.py) running on the owner's PC: Task Scheduler
# runs this every hour ("DGG DVR Kick captions"); it starts the reader unless one is running already.
# The reader takes its list of recordings from the published site and waits for new ones when it's
# done, so it needs nothing else from this checkout. Output: data/cache/kick-subs-backfill.log.
$repo = Split-Path -Parent $PSScriptRoot
$running = Get-CimInstance Win32_Process -Filter "Name='python.exe'" | Where-Object { $_.CommandLine -match 'kick_captions\.py' }
if ($running) { exit 0 }
Start-Process -FilePath "cmd.exe" -WorkingDirectory $repo -WindowStyle Hidden -ArgumentList @(
  "/c", "python -I scripts\kick_captions.py --from-site --watch --budget 100000000 >> data\cache\kick-subs-backfill.log 2>&1"
)
