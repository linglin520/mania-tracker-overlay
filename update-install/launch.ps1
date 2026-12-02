$ErrorActionPreference = 'Stop'
$stage = [IO.Path]::GetDirectoryName($env:MANIA_OVERLAY_UPDATE_PLAN)
[IO.File]::WriteAllText([IO.Path]::Combine($stage, 'launcher.started'), '1')
$plan = [IO.File]::ReadAllText($env:MANIA_OVERLAY_UPDATE_PLAN) | ConvertFrom-Json
$ready = [IO.Path]::Combine($stage, 'ready')

$command = @'
$ErrorActionPreference = 'Stop'
$stage = [IO.Path]::GetDirectoryName($env:MANIA_OVERLAY_UPDATE_PLAN)
[IO.File]::WriteAllText([IO.Path]::Combine($stage, 'helper.started'), '1')
& ([IO.Path]::Combine($stage, 'install.ps1'))
exit $LASTEXITCODE
'@

$start = New-Object System.Diagnostics.ProcessStartInfo
$start.FileName = $env:MANIA_OVERLAY_UPDATE_POWERSHELL
$start.WorkingDirectory = [IO.Path]::GetDirectoryName($stage)
$start.Arguments = '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ' +
  [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true

# libuv assigns its direct child to a kill-on-parent-exit job with silent
# breakaway enabled. The native grandchild can keep running after Electron quits.
$worker = [System.Diagnostics.Process]::Start($start)
try {
  $stdout = $worker.StandardOutput.ReadToEndAsync()
  $stderr = $worker.StandardError.ReadToEndAsync()
  $deadline = [DateTime]::UtcNow.AddSeconds(30)
  while ([DateTime]::UtcNow -lt $deadline) {
    if ($worker.HasExited) {
      foreach ($line in @($stdout.GetAwaiter().GetResult(), $stderr.GetAwaiter().GetResult())) {
        if ($line.Length) { [Console]::Error.WriteLine($line.Substring(0, [Math]::Min(4096, $line.Length))) }
      }
      throw ('Independent helper exited before readiness ({0}).' -f $worker.ExitCode)
    }
    if ([IO.File]::Exists($ready)) {
      $token = $null
      try { $token = [IO.File]::ReadAllText($ready) } catch [IO.IOException] { }
      if ($token -ceq $plan.token) { return }
    }
    Start-Sleep -Milliseconds 70
  }
  throw 'Independent helper did not become ready.'
} finally {
  $worker.Dispose()
}
