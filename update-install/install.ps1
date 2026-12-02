$ErrorActionPreference = 'Stop'
$plan = [IO.File]::ReadAllText($env:MANIA_OVERLAY_UPDATE_PLAN) | ConvertFrom-Json
$utf8 = New-Object System.Text.UTF8Encoding($false)
$old = $null
$instance = $null
$previousMoved = $false
$replacementMoved = $false
$authorized = $false
$failed = $false
$phase = 'locate original process'

function Path-InStage([string] $name) {
  return [IO.Path]::Combine($plan.stage, $name)
}

function Write-Failure([string] $message) {
  try { [IO.File]::AppendAllText((Path-InStage 'failure.log'), $message + "`n", $utf8) } catch { }
}

function Has-Token([string] $name) {
  $file = Path-InStage $name
  return [IO.File]::Exists($file) -and [IO.File]::ReadAllText($file) -ceq $plan.token
}

function Add-InstallPathResolver {
  Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class ManiaInstallPath {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetFinalPathNameByHandle(SafeFileHandle file, StringBuilder path, uint size, uint flags);

    public static string Resolve(string file) {
        using (FileStream stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) {
            StringBuilder path = new StringBuilder(512);
            uint length = GetFinalPathNameByHandle(stream.SafeFileHandle, path, (uint)path.Capacity, 0);
            if (length == 0) throw new Win32Exception(Marshal.GetLastWin32Error());
            if (length >= path.Capacity) {
                path = new StringBuilder(checked((int)length + 1));
                length = GetFinalPathNameByHandle(stream.SafeFileHandle, path, (uint)path.Capacity, 0);
                if (length == 0 || length >= path.Capacity) throw new IOException("Could not resolve the executable path.");
            }
            return path.ToString();
        }
    }
}
'@
}

function Read-Tree([IO.DirectoryInfo] $directory, [string] $prefix, [hashtable] $entries) {
  if ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unsafe installation directory.' }
  foreach ($item in $directory.GetFileSystemInfos()) {
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $entries.Count -ge 4096) {
      throw 'The installation contains an unsupported filesystem entry.'
    }
    $name = ($prefix + $item.Name).Normalize().ToLowerInvariant()
    if ($item -is [IO.DirectoryInfo]) {
      $entries.Add($name, 'directory')
      Read-Tree $item ($name + '/') $entries
    } else {
      $entries.Add($name, 'file')
    }
  }
}

function Verify-Target([string] $directory) {
  $observed = @{}
  Read-Tree (New-Object IO.DirectoryInfo($directory)) '' $observed
  if ($observed.Count -ne $plan.installedPaths.Count) {
    throw ('The installation files changed after preparation: expected {0} paths, found {1}.' -f $plan.installedPaths.Count, $observed.Count)
  }
  foreach ($entry in $plan.installedPaths) {
    if ($observed[$entry[0]] -cne $entry[1]) { throw ('The installation path changed after preparation: ' + $entry[0]) }
  }
}

function Move-Directory([string] $source, [string] $destination) {
  $deadline = [DateTime]::UtcNow.AddSeconds(6)
  while ($true) {
    try { [IO.Directory]::Move($source, $destination); return }
    catch [IO.IOException] {
      if ([DateTime]::UtcNow -ge $deadline -or [IO.Directory]::Exists($destination)) { throw }
      Start-Sleep -Milliseconds 150
    }
  }
}

# Encode argument boundaries using the Windows C runtime quoting rules.
function Quote-Argument([string] $argument) {
  $quoted = [regex]::Replace($argument, '(\\*)"', '$1$1\"')
  $quoted = [regex]::Replace($quoted, '\\+$', '$0$0')
  return '"' + $quoted + '"'
}

function Start-Overlay([bool] $health) {
  $info = New-Object System.Diagnostics.ProcessStartInfo
  $info.FileName = $plan.executable
  $info.WorkingDirectory = $plan.target
  $info.UseShellExecute = $false
  $info.Arguments = ($plan.args | ForEach-Object { Quote-Argument $_ }) -join ' '
  foreach ($name in @('ELECTRON_RUN_AS_NODE', 'MANIA_OVERLAY_UPDATE_PLAN', 'MANIA_OVERLAY_UPDATE_ACK', 'MANIA_OVERLAY_UPDATE_TOKEN', 'MANIA_OVERLAY_UPDATE_RESTORED')) {
    [void] $info.EnvironmentVariables.Remove($name)
  }
  if ($health) {
    $info.EnvironmentVariables['MANIA_OVERLAY_UPDATE_ACK'] = Path-InStage 'health'
    $info.EnvironmentVariables['MANIA_OVERLAY_UPDATE_TOKEN'] = $plan.token
  } else { $info.EnvironmentVariables['MANIA_OVERLAY_UPDATE_RESTORED'] = '1' }
  $child = [System.Diagnostics.Process]::Start($info)
  # Hold the process handle until completion so this ID cannot refer to a different process.
  [void] $child.Handle
  return $child
}

try {
  Set-Location -LiteralPath ([IO.Path]::GetDirectoryName($plan.target))
  $old = [System.Diagnostics.Process]::GetProcessById($plan.oldPid)
  [void] $old.Handle
  if ($old.HasExited) { throw 'The original process already exited.' }
  $phase = 'verify installed files'
  Verify-Target $plan.target
  $phase = 'load native path resolver'
  Add-InstallPathResolver
  $phase = 'match original executable'
  $runningPath = [ManiaInstallPath]::Resolve($old.MainModule.FileName)
  $plannedPath = [ManiaInstallPath]::Resolve($plan.executable)
  if (![string]::Equals($runningPath, $plannedPath, [StringComparison]::Ordinal)) {
    throw 'The original process does not match the installation executable.'
  }
  $phase = 'publish helper readiness'
  [IO.File]::WriteAllText((Path-InStage 'helper.pid'), [string] $PID, $utf8)
  [IO.File]::WriteAllText((Path-InStage 'ready'), $plan.token, $utf8)
  $phase = 'wait for installation consent'
  $deadline = [DateTime]::UtcNow.AddSeconds(15)
  while (!(Has-Token 'go')) {
    if ([DateTime]::UtcNow -ge $deadline) { throw 'Installation was not authorized.' }
    Start-Sleep -Milliseconds 120
  }
  $authorized = $true
  $phase = 'wait for original process exit'
  if (!$old.WaitForExit(60000)) { throw 'The original process did not exit.' }
  $phase = 'swap installation directories'
  Verify-Target $plan.target
  Move-Directory $plan.target (Path-InStage 'backup')
  $previousMoved = $true
  Verify-Target (Path-InStage 'backup')
  Move-Directory $plan.candidate $plan.target
  $replacementMoved = $true
  $phase = 'start and verify the updated app'
  $instance = Start-Overlay $true
  $deadline = [DateTime]::UtcNow.AddSeconds(40)
  while (!(Has-Token 'health')) {
    if ($instance.HasExited -and !(Has-Token 'health')) { throw 'The replacement exited before confirming startup.' }
    if ([DateTime]::UtcNow -ge $deadline) { throw 'The replacement did not confirm startup.' }
    Start-Sleep -Milliseconds 120
  }
} catch {
  $failed = $true
  Write-Failure ('{0}: {1}' -f $phase, $_.Exception.Message)
  try {
    if ($instance -and !$instance.HasExited) {
      $instance.Kill()
      if (!$instance.WaitForExit(6000)) { throw 'The replacement is still running. The original remains in backup.' }
    }
    if ($replacementMoved) { Move-Directory $plan.target (Path-InStage 'rejected') }
    if ($previousMoved) {
      Move-Directory (Path-InStage 'backup') $plan.target
      $previousMoved = $false
    }
    if ($authorized -and $old -and $old.HasExited) {
      $restored = Start-Overlay $false
      $restored.Dispose()
    }
  } catch { Write-Failure $_.Exception.Message }
} finally {
  if ($old) { $old.Dispose() }
  if ($instance) { $instance.Dispose() }
  if ($authorized -and !$failed) {
    Remove-Item -LiteralPath $plan.stage -Recurse -Force -ErrorAction SilentlyContinue
  } elseif ($authorized -and !$previousMoved) {
    Remove-Item -LiteralPath (Path-InStage 'extracted'), (Path-InStage 'rejected') -Recurse -Force -ErrorAction SilentlyContinue
  }
  if ($authorized -and (!$failed -or !$previousMoved)) {
    Remove-Item -LiteralPath ([IO.Path]::Combine($plan.lock, 'owner.json')) -Force -ErrorAction SilentlyContinue
    try { [IO.Directory]::Delete($plan.lock) } catch { Write-Failure $_.Exception.Message }
  }
}
if ($failed) { exit 1 }
