<#
.SYNOPSIS
  hq agent-run 실행 중에 진짜 Ctrl+C(CTRL_C_EVENT)를 보내고, 남는 프로세스가 없는지 확인한다.

.DESCRIPTION
  터미널에서 Ctrl+C를 누르면 Windows는 그 콘솔에 붙은 프로세스들에 CTRL_C_EVENT를 보낸다.
  이 스크립트는 같은 일을 사람 없이 한다.
    1. hq agent-run을 숨긴 새 콘솔에서 실행한다.
    2. 에이전트가 지정한 명령(기본: Start-Sleep)을 시작할 때까지 원본 로그를 지켜본다.
    3. 별도 프로세스가 그 콘솔에 붙어(AttachConsole) GenerateConsoleCtrlEvent로 Ctrl+C를 보낸다.
    4. 실행 결과가 cancelled인지, 실행 중에 새로 생긴 프로세스가 남지 않았는지 비교한다.
  종료 코드: 0 = 통과, 1 = 실패, 2 = 준비 실패(명령이 시작되지 않음 등)

.EXAMPLE
  pwsh scripts/check-ctrl-c.ps1 -Worktree C:\path\to\sample-worktree
#>
param(
  [Parameter(Mandatory)] [string] $Worktree,
  [ValidateSet('codex', 'claude', 'agy')] [string] $Agent = 'codex',
  [string] $Prompt = 'PowerShell에서 Start-Sleep -Seconds 120 을 실행하라. 파일은 만들거나 고치지 말 것.',
  # 원본 로그에서 이 정규식이 보이면 명령이 시작된 것으로 본다
  [string] $Trigger = '"command_execution".*Start-Sleep',
  [int] $WaitForCommandSec = 180,
  # 명령이 시작된 뒤 Ctrl+C까지 기다리는 시간 (손자 프로세스가 확실히 뜨도록)
  [int] $SettleSec = 3
)
$ErrorActionPreference = 'Stop'

$repo = Split-Path $PSScriptRoot -Parent
$main = Join-Path $repo 'packages\cli\dist\main.js'
if (-not (Test-Path $main)) { Write-Error "먼저 빌드하세요: npm run build"; exit 2 }
$agentId = @{ codex = 'codex'; claude = 'claude-code'; agy = 'antigravity' }[$Agent]
$work = Join-Path ([IO.Path]::GetTempPath()) ("hq-ctrlc-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory $work | Out-Null
$promptFile = Join-Path $work 'prompt.txt'
[IO.File]::WriteAllText($promptFile, $Prompt, [Text.UTF8Encoding]::new($false))
$logDir = Join-Path $work 'logs'
$jsonl = Join-Path $logDir "$agentId.jsonl"
$resultFile = Join-Path $logDir "$agentId.result.json"

function Get-ProcSnapshot {
  $map = @{}
  foreach ($p in Get-CimInstance Win32_Process) {
    $map[[int]$p.ProcessId] = [pscustomobject]@{
      Id = [int]$p.ProcessId; ParentId = [int]$p.ParentProcessId; Name = $p.Name
      Created = $p.CreationDate; Cmd = $p.CommandLine
    }
  }
  $map
}
function Get-Descendants($snapshot, [int]$rootId) {
  $ids = [Collections.Generic.HashSet[int]]::new(); [void]$ids.Add($rootId)
  do {
    $added = $false
    foreach ($p in $snapshot.Values) {
      if ($ids.Contains($p.ParentId) -and -not $ids.Contains($p.Id) -and $p.Created -ge $snapshot[$rootId].Created) {
        [void]$ids.Add($p.Id); $added = $true
      }
    }
  } while ($added)
  $ids
}
function Format-Proc($p) {
  $cmd = if ($p.Cmd) { $p.Cmd.Substring(0, [Math]::Min(110, $p.Cmd.Length)) } else { '(명령줄 숨김: 다른 사용자 계정)' }
  "{0,6} {1,-22} 부모 {2,6}  {3}" -f $p.Id, $p.Name, $p.ParentId, $cmd
}

$before = Get-ProcSnapshot

# 1. 숨긴 새 콘솔에서 실행 (ShellExecute → 새 콘솔. 사용자가 터미널에서 실행한 것과 같은 구조)
$node = (Get-Command node).Source
$argLine = "`"$main`" agent-run $Agent --cwd `"$Worktree`" --prompt-file `"$promptFile`" --log-dir `"$logDir`" --timeout 600"
$target = Start-Process -FilePath $node -ArgumentList $argLine -WindowStyle Hidden -PassThru
Write-Host "hq agent-run 시작: pid $($target.Id), 로그 $logDir"

# 2. 명령이 시작될 때까지 대기
$deadline = (Get-Date).AddSeconds($WaitForCommandSec)
$started = $false
while ((Get-Date) -lt $deadline -and -not $target.HasExited) {
  if ((Test-Path $jsonl) -and (Select-String -LiteralPath $jsonl -Pattern $Trigger -Quiet)) { $started = $true; break }
  Start-Sleep -Milliseconds 500
}
if (-not $started) {
  Write-Host "✗ 준비 실패: ${WaitForCommandSec}초 안에 명령이 시작되지 않았습니다 (종료 여부: $($target.HasExited))"
  if (-not $target.HasExited) { taskkill /PID $target.Id /T /F | Out-Null }
  exit 2
}
Start-Sleep -Seconds $SettleSec

$during = Get-ProcSnapshot
$tree = Get-Descendants $during $target.Id
# 이 스크립트가 띄운 점검용 프로세스는 빼되, hq 트리(이것도 스크립트의 자식)는 남긴다
$self = Get-Descendants $during $PID
$newIds = $during.Keys | Where-Object { -not $before.ContainsKey($_) -and ($tree.Contains($_) -or -not $self.Contains($_)) }
Write-Host "`nCtrl+C 직전: hq 프로세스 트리 $($tree.Count)개, 실행 뒤 새로 생긴 프로세스 $(@($newIds).Count)개"
foreach ($id in $tree) { Write-Host ("  [트리] " + (Format-Proc $during[$id])) }

# 3. 그 콘솔에 붙어 CTRL_C_EVENT 보내기 (별도 프로세스: 이 셸의 콘솔을 떼지 않으려고)
$helper = @"
Add-Type -Namespace HqCtrlC -Name Native -MemberDefinition '
[DllImport("kernel32.dll", SetLastError=true)] public static extern bool FreeConsole();
[DllImport("kernel32.dll", SetLastError=true)] public static extern bool AttachConsole(uint pid);
[DllImport("kernel32.dll", SetLastError=true)] public static extern bool SetConsoleCtrlHandler(IntPtr h, bool add);
[DllImport("kernel32.dll", SetLastError=true)] public static extern bool GenerateConsoleCtrlEvent(uint ev, uint group);'
[HqCtrlC.Native]::FreeConsole() | Out-Null
if (-not [HqCtrlC.Native]::AttachConsole($($target.Id))) { exit 10 }
[HqCtrlC.Native]::SetConsoleCtrlHandler([IntPtr]::Zero, `$true) | Out-Null
if (-not [HqCtrlC.Native]::GenerateConsoleCtrlEvent(0, 0)) { exit 11 }
Start-Sleep -Milliseconds 500
exit 0
"@
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($helper))
$sentAt = Get-Date
$h = Start-Process -FilePath (Get-Process -Id $PID).Path -ArgumentList "-NoProfile -NonInteractive -EncodedCommand $encoded" -WindowStyle Hidden -Wait -PassThru
if ($h.ExitCode -ne 0) { Write-Host "✗ Ctrl+C를 보내지 못했습니다 (helper 종료 코드 $($h.ExitCode))"; taskkill /PID $target.Id /T /F | Out-Null; exit 2 }
Write-Host "`nCtrl+C 보냄 ($($sentAt.ToString('HH:mm:ss')))"

# 4. 결과 확인
if (-not $target.WaitForExit(30000)) { Write-Host "✗ Ctrl+C 뒤 30초가 지나도 hq가 끝나지 않았습니다"; taskkill /PID $target.Id /T /F | Out-Null; exit 1 }
$elapsed = ((Get-Date) - $sentAt).TotalSeconds
Start-Sleep -Seconds 2
$after = Get-ProcSnapshot
$alive = { param($p) $after.ContainsKey($p.Id) -and $after[$p.Id].Created -eq $p.Created }
$treeLeft = @($tree | Where-Object { & $alive $during[$_] } | ForEach-Object { $during[$_] })
$suspects = '^(node|pwsh|powershell|cmd|conhost|codex.*|claude|agy|bash|sh)\.exe$'
$otherLeft = @($newIds | Where-Object { -not $tree.Contains($_) } | ForEach-Object { $during[$_] } |
  Where-Object { $_.Name -match $suspects -and (& $alive $_) })

$result = if (Test-Path $resultFile) { Get-Content $resultFile -Raw | ConvertFrom-Json } else { $null }
$outcome = if ($result) { $result.outcome } else { '(result.json 없음)' }
Write-Host "hq 종료: 종료 코드 $($target.ExitCode), $([Math]::Round($elapsed, 1))초 뒤, outcome = $outcome"
if ($treeLeft.Count) { Write-Host "✗ 트리에 남은 프로세스:"; $treeLeft | ForEach-Object { Write-Host ("  " + (Format-Proc $_)) } }
else { Write-Host "✓ hq 프로세스 트리($($tree.Count)개)가 모두 종료됨" }
if ($otherLeft.Count) { Write-Host "! 트리 밖에서 새로 생겨 아직 살아 있는 셸·node (샌드박스가 띄웠을 수 있음):"; $otherLeft | ForEach-Object { Write-Host ("  " + (Format-Proc $_)) } }
else { Write-Host "✓ 트리 밖에서 새로 생긴 셸·node도 남지 않음" }

$ok = ($outcome -eq 'cancelled') -and ($target.ExitCode -eq 130) -and ($treeLeft.Count -eq 0) -and ($otherLeft.Count -eq 0)
Write-Host $(if ($ok) { "`n✓ 통과" } else { "`n✗ 실패" })
Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
exit $(if ($ok) { 0 } else { 1 })
