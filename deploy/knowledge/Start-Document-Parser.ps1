param(
    [ValidateRange(5,3600)][int]$IdleSeconds = 600,
    [string]$Java = $env:DRAGON_PARSER_JAVA,
    [ValidateRange(1,65535)][int]$Port = 58322
)

$ErrorActionPreference = 'Stop'
$health = "http://127.0.0.1:$Port/health"
$jar = Join-Path $PSScriptRoot 'parser-windows.jar'
$ocr = Join-Path $PSScriptRoot 'ocr-runtime\Library\bin'
$languageData = Join-Path $PSScriptRoot 'tessdata'

function Is-Ready {
    try { return (Invoke-RestMethod -Uri $health -TimeoutSec 2).ready -eq $true }
    catch { return $false }
}

if (Is-Ready) {
    Write-Output "DragonAgent document parser is already ready on port $Port."
    return
}
if (!(Test-Path -LiteralPath $jar -PathType Leaf)) {
    throw 'Build the DragonAgent parser JAR and place it next to this script as parser-windows.jar.'
}
if (!$Java) { $Java = 'java.exe' }
$javaPath = (Get-Command $Java -CommandType Application -ErrorAction Stop).Source
if (Test-Path -LiteralPath (Join-Path $ocr 'tesseract.exe') -PathType Leaf) {
    $env:Path = "$ocr;$env:Path"
    $env:TESSDATA_PREFIX = $languageData
}
$log = Join-Path $PSScriptRoot 'logs'
New-Item -ItemType Directory -Path $log -Force | Out-Null
$parameters = @{
    FilePath = $javaPath
    ArgumentList = @('-Xmx448m', '-XX:ActiveProcessorCount=2', '-Djava.awt.headless=true',
        '-Ddragon.parser.host=127.0.0.1', "-Ddragon.parser.port=$Port",
        "-Ddragon.parser.idleSeconds=$IdleSeconds", '-jar', ('"' + $jar + '"'))
    WindowStyle = 'Hidden'
    WorkingDirectory = $PSScriptRoot
    RedirectStandardOutput = Join-Path $log 'parser.out.log'
    RedirectStandardError = Join-Path $log 'parser.err.log'
    PassThru = $true
}
$spawn = Start-Process @parameters
for ($attempt = 0; $attempt -lt 40; $attempt++) {
    if (Is-Ready) {
        Write-Output "DragonAgent document parser is ready on port $Port."
        return
    }
    if ($spawn.HasExited) { break }
    Start-Sleep -Milliseconds 250
}
throw "Could not start the document parser. Check $log."
