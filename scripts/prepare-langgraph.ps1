param(
    [string] $Uv = 'uv',
    [string] $BuildPython = 'python',
    [switch] $Offline
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$Root = Split-Path -Parent $PSScriptRoot
$Version = '3.13.11'
$Sha256 = '1EC066FB61BA5E8C73E29E048CD07C26850F74585E3A116005135B31B8004890'
$Cache = Join-Path $Root '.cache\langgraph-download'
$Runtime = Join-Path $Root '.runtime\langgraph'
$Archive = Join-Path $Cache "python-$Version-embed-amd64.zip"
$Requirements = Join-Path $Cache 'requirements.txt'
New-Item -ItemType Directory -Path $Cache -Force | Out-Null
if (-not (Test-Path -LiteralPath $Archive)) {
    $Partial = "$Archive.download"
    Invoke-WebRequest -Uri "https://www.python.org/ftp/python/$Version/python-$Version-embed-amd64.zip" -OutFile $Partial
    if ((Get-FileHash -LiteralPath $Partial -Algorithm SHA256).Hash -ne $Sha256) {
        throw 'Python 嵌入式运行时校验失败。'
    }
    Move-Item -LiteralPath $Partial -Destination $Archive -Force
}
if ((Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash -ne $Sha256) {
    throw 'Python 嵌入式运行时校验失败。'
}
$env:UV_CACHE_DIR = Join-Path $Root '.cache\langgraph-uv'
$env:UV_PYTHON_DOWNLOADS = 'never'
& $BuildPython -c "import sys; assert sys.version_info[:2] == (3,13), sys.version"
if ($Offline) { $env:UV_OFFLINE = '1' }
& $Uv export --project (Join-Path $Root 'backend') --python $BuildPython --locked --no-dev --no-emit-project --output-file $Requirements | Out-Null
$Staging = Join-Path $Cache ([Guid]::NewGuid().ToString('N'))
Expand-Archive -LiteralPath $Archive -DestinationPath $Staging
& $Uv pip install --python $BuildPython --python-version 3.13 --target (Join-Path $Staging 'Lib\site-packages') --require-hashes --only-binary=:all: -r $Requirements
Set-Content -LiteralPath (Join-Path $Staging 'python313._pth') -Encoding ascii -Value @('python313.zip', '.', 'Lib\site-packages')
& (Join-Path $Staging 'python.exe') -I -B -c 'from langgraph.graph import StateGraph; from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver'
Copy-Item -LiteralPath (Join-Path $Root 'backend\uv.lock') -Destination (Join-Path $Staging 'uv.lock')
if (Test-Path -LiteralPath $Runtime) {
    $Existing = (Resolve-Path -LiteralPath $Runtime).Path
    if ($Existing -ne [IO.Path]::GetFullPath($Runtime)) { throw '运行时目录解析异常。' }
    Move-Item -LiteralPath $Existing -Destination (Join-Path $Cache ('previous-' + [Guid]::NewGuid().ToString('N')))
}
Move-Item -LiteralPath $Staging -Destination $Runtime
Write-Output $Runtime
