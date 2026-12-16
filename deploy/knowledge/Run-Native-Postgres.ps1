param([string]$KnowledgeRoot = $env:DRAGON_RAG_HOME)

$ErrorActionPreference = 'Stop'
if (!$KnowledgeRoot) { $KnowledgeRoot = $PSScriptRoot }
$root = (Resolve-Path -LiteralPath $KnowledgeRoot).Path
$postgres = Join-Path $root 'postgresql-16.16\bin\postgres.exe'
$data = Join-Path $root 'postgresql-data'
if (!(Test-Path -LiteralPath $postgres -PathType Leaf) -or !(Test-Path -LiteralPath (Join-Path $data 'PG_VERSION') -PathType Leaf)) {
    throw 'The dedicated PostgreSQL installation or initialized data directory is missing.'
}

$start = [Diagnostics.ProcessStartInfo]::new()
$start.FileName = $postgres
$start.ArgumentList.Add('-D')
$start.ArgumentList.Add($data)
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$logPath = Join-Path $root 'postgresql-task.log'
$log = [IO.File]::Open($logPath, [IO.FileMode]::Append, [IO.FileAccess]::Write, [IO.FileShare]::Read)
try {
    $service = [Diagnostics.Process]::Start($start)
    try {
        $output = $service.StandardOutput.BaseStream.CopyToAsync([IO.Stream]::Null)
        $diagnostics = $service.StandardError.BaseStream.CopyToAsync($log)
        $service.WaitForExit()
        $output.GetAwaiter().GetResult()
        $diagnostics.GetAwaiter().GetResult()
        exit $service.ExitCode
    } finally { $service.Dispose() }
} finally { $log.Dispose() }
