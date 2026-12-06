# The Kick caption backfill (scripts/kick_captions.py) on the owner's PC, until it has caught up with
# Kick; after that new recordings are the home server's to read. Task Scheduler runs this every hour
# ("DGG DVR Kick captions"); it starts the reader unless one is running already. The reader takes its
# list of recordings from the published site, so it needs nothing else from this checkout.
# Output: data/cache/kick-subs-backfill.log.
# The work is split with readers on other machines ($remotes, each set up with
# `scripts/kick_remote.py setup HOST k/n`): this one reads part 0 of $parts, one piece a second, and
# each hour the others' finished transcripts are pulled in here (log: data/cache/kick-remote.log)
# for the "DGG DVR Kick captions check" to commit. A host that has caught up and been pulled in full
# gets data/cache/kick-remote-HOST.done. When this part has caught up too, the task removes itself.
$repo = Split-Path -Parent $PSScriptRoot
$cache = "$repo\data\cache"
$remotes = @("oracle-vps")
$parts = 1 + $remotes.Count  # all of them, finished or not, so the split never moves
$env:KICK_SUBS_PACE = "1"
foreach ($h in $remotes) {
  if (Test-Path "$cache\kick-remote-$h.done") { continue }
  Start-Process -FilePath "cmd.exe" -WorkingDirectory $repo -WindowStyle Hidden -Wait -ArgumentList @(
    "/c", "python -I scripts\kick_remote.py pull $h >> data\cache\kick-remote.log 2>&1"
  )
}
$running = Get-CimInstance Win32_Process -Filter "Name='python.exe'" | Where-Object { $_.CommandLine -match 'kick_captions\.py' }
if ($running) { exit 0 }
if (-not (Test-Path "$cache\kick-backfill-sage.done")) {
  Set-Location $repo
  $left = & python -I scripts\kick_captions.py --from-site --list --part "0/$parts" --skip-youtube --ended-before 1796601600 2>$null | Select-String '^left: 0 '
  if ($left) {
    Set-Content "$cache\kick-backfill-sage.done" (Get-Date -Format 'yyyy-MM-dd HH:mm')
    Add-Content "$cache\kick-subs-backfill.log" "$(Get-Date -Format 'yyyy-MM-dd HH:mm') kick captions: part 0/$parts caught up, reader stopped for good"
  } else {
    Start-Process -FilePath "cmd.exe" -WorkingDirectory $repo -WindowStyle Hidden -ArgumentList @(
      "/c", "python -I scripts\kick_captions.py --from-site --budget 100000000 --part 0/$parts --skip-youtube --ended-before 1796601600 >> data\cache\kick-subs-backfill.log 2>&1"
    )
    exit 0
  }
}
$pending = $remotes | Where-Object { -not (Test-Path "$cache\kick-remote-$_.done") }
if (-not $pending) {
  Add-Content "$cache\kick-subs-backfill.log" "$(Get-Date -Format 'yyyy-MM-dd HH:mm') kick captions: backfill finished on every machine; removing the scheduled task"
  Unregister-ScheduledTask -TaskName "DGG DVR Kick captions" -Confirm:$false -ErrorAction SilentlyContinue
}
