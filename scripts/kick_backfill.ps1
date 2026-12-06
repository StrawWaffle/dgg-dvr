# Keeps the Kick caption backfill (scripts/kick_captions.py) running on the owner's PC: Task Scheduler
# runs this every hour ("DGG DVR Kick captions"); it starts the reader unless one is running already.
# The reader takes its list of recordings from the published site and waits for new ones when it's
# done, so it needs nothing else from this checkout. Output: data/cache/kick-subs-backfill.log.
# The work is split with readers on other machines ($remotes, each set up with
# `scripts/kick_remote.py setup HOST k/n`): this one reads part 0 of $parts, one piece a second, and
# each hour the others' finished transcripts are pulled in here (log: data/cache/kick-remote.log)
# for the "DGG DVR Kick captions check" to commit.
$repo = Split-Path -Parent $PSScriptRoot
$remotes = @("oracle-vps")
$parts = 1 + $remotes.Count
foreach ($h in $remotes) {
  Start-Process -FilePath "cmd.exe" -WorkingDirectory $repo -WindowStyle Hidden -Wait -ArgumentList @(
    "/c", "python -I scripts\kick_remote.py pull $h >> data\cache\kick-remote.log 2>&1"
  )
}
$running = Get-CimInstance Win32_Process -Filter "Name='python.exe'" | Where-Object { $_.CommandLine -match 'kick_captions\.py' }
if ($running) { exit 0 }
$env:KICK_SUBS_PACE = "1"
Start-Process -FilePath "cmd.exe" -WorkingDirectory $repo -WindowStyle Hidden -ArgumentList @(
  "/c", "python -I scripts\kick_captions.py --from-site --watch --budget 100000000 --part 0/$parts >> data\cache\kick-subs-backfill.log 2>&1"
)
