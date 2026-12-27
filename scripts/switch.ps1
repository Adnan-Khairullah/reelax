# Turns the helper on or off from the desktop. "install" puts the two shortcuts there.
param([Parameter(Mandatory)][ValidateSet('on', 'off', 'install')][string]$Action)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$log = Join-Path $root 'helper.log'
$shell = New-Object -ComObject WScript.Shell

function Show-Note([string]$Text, [int]$Icon = 64) { [void]$shell.Popup($Text, 6, 'Reelax', $Icon) }

# The helper holds this port while it runs. The command line is checked, so nothing else is ever stopped.
function Get-Helper {
  $port = Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 47613 -State Listen -ErrorAction SilentlyContinue
  if (-not $port) { return }
  Get-CimInstance Win32_Process -Filter "ProcessId=$($port.OwningProcess)" |
    Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -match 'helper[\\/]run\.js' }
}

function Wait-Helper([bool]$Running) {
  for ($i = 0; $i -lt 40; $i++) {
    if ([bool](Get-Helper) -eq $Running) { return $true }
    Start-Sleep -Milliseconds 250
  }
  $false
}

switch ($Action) {
  'on' {
    if (Get-Helper) { Show-Note 'Reelax is already on.'; break }
    Start-Process cmd.exe -ArgumentList '/d /c node helper\run.js > helper.log 2>&1' -WorkingDirectory $root -WindowStyle Hidden
    if (Wait-Helper $true) { Show-Note 'Reelax is on. Your PC now reads your reels and does the steps you approve.' }
    else { Show-Note "Reelax could not start.`n`n$((Get-Content $log -Tail 3 -ErrorAction SilentlyContinue) -join "`n")" 16 }
  }
  'off' {
    $helper = Get-Helper
    if (-not $helper) { Show-Note 'Reelax is already off.'; break }
    $busy = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($helper.ProcessId)" | Where-Object Name -ne 'conhost.exe'
    if ($busy) {
      # 4 = Yes/No, 48 = warning, 256 = No is the default. 6 = Yes
      $answer = $shell.Popup("Reelax is working on something right now. A step that is stopped halfway may be partly done.`n`nTurn it off anyway?", 0, 'Reelax', 4 + 48 + 256)
      if ($answer -ne 6) { break }
    }
    & taskkill.exe /T /F /PID $helper.ProcessId | Out-Null
    if (-not (Wait-Helper $false)) { Show-Note 'Reelax could not be turned off.' 16; break }
    & node (Join-Path $root 'helper\run.js') off
    $late = if ($LASTEXITCODE) { ' The website may still say it is on for 2 minutes.' }
    Show-Note "Reelax is off. New links wait on the website until you turn it on.$late"
    # Removes skills added since the last check that repeat others. Stays open until it is read
    $found = (& node (Join-Path $root 'helper\overlaps.js')) -join "`n"
    if ($found) { [void]$shell.Popup("Removed, because you already had these covered:`n`n$found`n`nSkills are in the Recycle Bin, plugins are only switched off.", 0, 'Reelax', 64) }
  }
  'install' {
    $desktop = [Environment]::GetFolderPath('Desktop')
    foreach ($name in 'On', 'Off') {
      $link = $shell.CreateShortcut((Join-Path $desktop "Reelax $name.lnk"))
      $link.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
      # Windows blocks script files by default, so this one is allowed by name
      $link.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PSCommandPath`" $($name.ToLower())"
      $link.WorkingDirectory = $root
      $link.IconLocation = Join-Path $PSScriptRoot "icons\$($name.ToLower()).ico"
      $link.WindowStyle = 7 # minimised, so no window flashes up
      $link.Description = "Turn the Reelax helper $($name.ToLower())"
      $link.Save()
      "Made $($link.FullName)"
    }
  }
}
