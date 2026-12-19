<#
Takes the README's previews on a Hyper-V VM and copies them into previews/.

The VM is restored to a checkpoint first, so each run starts the same. VS Code runs on the desktop of -Credential's
account, which must be signed in at that checkpoint (a disconnected session is enough, and keeps it off the VM's
screen). Node and VS Code are unpacked into C:\Work\tools when the checkpoint lacks them.

  .\vm.ps1 -Credential $cred -Checkpoint 'Signed in' -SaveAs 'usage-bars previews'   installs, saves a checkpoint, takes every preview
  .\vm.ps1 -Credential $cred -Checkpoint 'usage-bars previews'                       later runs, from that checkpoint
  .\vm.ps1 ... -Only 'cache fill.png'                                                one preview
  .\vm.ps1 ... -Dump                                                                 the window and the panel's HTML, to previews/dump
#>
param(
  [Parameter(Mandatory)][pscredential]$Credential,
  [Parameter(Mandatory)][string]$Checkpoint,
  [string]$VMName = 'Win11 Pro',
  [string]$SaveAs,
  [string]$Only,
  [switch]$Dump,
  [int]$TimeoutMinutes = 15
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$account = $Credential.UserName -replace '^.*\\', ''
$work = 'C:\Work\usage-bars'
$tools = 'C:\Work\tools'

# A native program's stderr comes back over PowerShell Direct as an error record, which $ErrorActionPreference = 'Stop'
# makes fatal: the guest commands below pipe it into plain output ("2>&1 | ForEach-Object { "$_" }").
function Invoke-Guest([scriptblock]$Script, [object[]]$Arguments = @()) {
  Invoke-Command -VMName $VMName -Credential $Credential -ScriptBlock $Script -ArgumentList $Arguments
}

Write-Host "Restoring '$Checkpoint'..."
Restore-VMSnapshot -VMName $VMName -Name $Checkpoint -Confirm:$false
if ((Get-VM $VMName).State -ne 'Running') { Start-VM $VMName }
# PowerShell Direct fails until the guest is up; the account's session may take a little longer to come back.
$deadline = (Get-Date).AddMinutes(5)
while ($true) {
  try { if (Invoke-Guest { param($name) [bool](query user 2>$null | Select-String "^\s*>?$name\s") } $account) { break } } catch { }
  if ((Get-Date) -gt $deadline) { throw "$account is not signed in on $VMName at '$Checkpoint'." }
  Start-Sleep 3
}

try {
  Write-Host 'Installing what the checkpoint lacks...'
  # Zip builds, unpacked: nothing to install, so no installer can stop on a dialog in this desktop-less session.
  Invoke-Guest {
    param($tools)
    $ProgressPreference = 'SilentlyContinue'
    New-Item -ItemType Directory -Force $tools | Out-Null
    $unpack = {
      param($url, $zip, $into)
      # curl.exe, not Invoke-WebRequest, which is slow on VS Code's 360 MB zip.
      & curl.exe -fsSL --retry 3 -o $zip $url
      if ($LASTEXITCODE) { throw "Could not download $url" }
      New-Item -ItemType Directory -Force $into | Out-Null
      & tar.exe -xf $zip -C $into 2>&1 | ForEach-Object { "$_" }
      if ($LASTEXITCODE) { throw "Could not unpack $zip" }
      Remove-Item $zip
    }
    if (-not (Test-Path "$tools\node\node.exe")) {
      # Assigned first: Windows PowerShell passes a JSON array down a pipeline as one object.
      $releases = Invoke-RestMethod 'https://nodejs.org/dist/index.json'
      $lts = ($releases | Where-Object { $_.lts } | Select-Object -First 1).version
      & $unpack "https://nodejs.org/dist/$lts/node-$lts-win-x64.zip" "$tools\node.zip" $tools
      Rename-Item "$tools\node-$lts-win-x64" 'node'
    }
    if (-not (Test-Path "$tools\vscode\Code.exe")) {
      & $unpack 'https://update.code.visualstudio.com/latest/win32-x64-archive/stable' "$tools\vscode.zip" "$tools\vscode"
    }
    # OneDrive's popups would cover the window.
    Get-Process OneDrive* -ErrorAction SilentlyContinue | Stop-Process -Force
  } $tools

  Write-Host 'Copying the mod in...'
  $session = New-PSSession -VMName $VMName -Credential $Credential
  try {
    $items = '.claude-plugin\plugin.json', 'hooks', 'types', 'previews\capture\capture.mjs', 'previews\capture\shots.mjs',
      'previews\capture\package.json', 'previews\capture\package-lock.json'
    foreach ($item in $items) {
      $target = Join-Path $work (Split-Path $item -Parent)
      Invoke-Command -Session $session -ArgumentList $target { param($dir) New-Item -ItemType Directory -Force $dir | Out-Null }
      Copy-Item -ToSession $session -Path (Join-Path $repo $item) -Destination $target -Recurse -Force
    }
  } finally { Remove-PSSession $session }
  Invoke-Guest {
    param($dir, $tools)
    Set-Location (Join-Path $dir 'previews\capture')
    if (-not (Test-Path 'node_modules\playwright-core')) {
      $env:Path = "$tools\node;$env:Path"
      & npm.cmd ci --no-audit --no-fund --loglevel=error 2>&1 | ForEach-Object { "$_" }
      if ($LASTEXITCODE) { throw 'npm ci failed' }
    }
    & "$tools\node\node.exe" capture.mjs --install-only --code "$tools\vscode\Code.exe" 2>&1 | ForEach-Object { "$_" }
    if ($LASTEXITCODE) { throw 'Installing Claude Code failed' }
  } $work, $tools

  if ($SaveAs) {
    Write-Host "Saving checkpoint '$SaveAs'..."
    Checkpoint-VM -Name $VMName -SnapshotName $SaveAs
  }

  # Programs run over PowerShell Direct have no desktop: a scheduled task starts the capture in the account's session.
  Write-Host 'Taking the previews...'
  $log = Invoke-Guest {
    param($dir, $tools, $name, $only, $dump, $minutes)
    $capture = Join-Path $dir 'previews\capture'
    $out = Join-Path $dir 'out'
    New-Item -ItemType Directory -Force $out | Out-Null
    Get-ChildItem $out -Filter *.png | Remove-Item
    $nodeArgs = "capture.mjs --repo `"$dir`" --out `"$out`" --code `"$tools\vscode\Code.exe`""
    if ($only) { $nodeArgs += " --only `"$only`"" }
    if ($dump) { $nodeArgs += ' --dump' }
    $step = Join-Path $dir 'step.ps1'
    $done = Join-Path $dir 'step.done'
    $logFile = Join-Path $dir 'step.log'
    Set-Content $step "Set-Location '$capture'; & '$tools\node\node.exe' $nodeArgs; `$LASTEXITCODE"
    Remove-Item $done, $logFile -ErrorAction SilentlyContinue
    $action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
      -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command `"& '$step' *> '$logFile'; Set-Content '$done' 1`""
    $principal = New-ScheduledTaskPrincipal -UserId "$env:COMPUTERNAME\$name" -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskName UsageBarsPreviews -Action $action -Principal $principal -Force | Out-Null
    Start-ScheduledTask -TaskName UsageBarsPreviews
    $deadline = (Get-Date).AddMinutes($minutes)
    while (-not (Test-Path $done) -and (Get-Date) -lt $deadline) { Start-Sleep 2 }
    Unregister-ScheduledTask -TaskName UsageBarsPreviews -Confirm:$false
    if (-not (Test-Path $done)) { "Timed out after $minutes minutes." }
    Get-Content $logFile -ErrorAction SilentlyContinue
  } $work, $tools, $account, $Only, $Dump.IsPresent, $TimeoutMinutes
  $log

  $session = New-PSSession -VMName $VMName -Credential $Credential
  try {
    Copy-Item -FromSession $session -Path (Join-Path $work 'out\*') -Destination (Join-Path $repo 'previews') -Recurse -Force
  } finally { Remove-PSSession $session }
  Write-Host "Copied the results to $(Join-Path $repo 'previews')."
} finally {
  Stop-VM $VMName -TurnOff -Force
}
