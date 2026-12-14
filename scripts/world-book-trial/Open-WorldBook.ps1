# Deploy under <trial>\entry, next to <trial>\app and an empty entry\book.
# Windows PowerShell 5.1. Never launch a bare unpacked EXE with the default profile.
[CmdletBinding()]
param([switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
try {
    $root = Split-Path -Parent $PSScriptRoot
    $app = Join-Path $root 'app'
    $data = Join-Path $PSScriptRoot 'book'
    $exe = Join-Path $app 'LoveCollegeAgent.exe'
    $resources = Join-Path $app 'resources'
    $bridge = Join-Path $resources 'lca-bridge'
    foreach ($dir in @($root, $PSScriptRoot, $app, $resources, $bridge, $data)) {
        $item = Get-Item -Force -LiteralPath $dir
        if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected trial directory' }
    }
    $connections = Join-Path $data 'connections'
    foreach ($path in @($connections, "$connections\providers.json", "$connections\mcp.json")) {
        if ((Test-Path -LiteralPath $path) -and ((Get-Item -Force -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected profile link' }
    }
    $manifest = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $PSScriptRoot 'build.json') | ConvertFrom-Json
    foreach ($pair in @(
        @{ File = $exe; Hash = $manifest.exeSha256 }
        @{ File = Join-Path $resources 'app.asar'; Hash = $manifest.asarSha256 }
        @{ File = Join-Path $bridge 'runtime-tools.js'; Hash = $manifest.bridgeSha256 }
    )) {
        if ((Get-FileHash -Algorithm SHA256 -LiteralPath $pair.File).Hash -ne $pair.Hash) { throw 'Unexpected build' }
    }
    # Apply only to this launcher and its child. Do not inherit a probe, developer
    # profile, alternate DSH, or a path to a personal connection file.
    foreach ($key in [Environment]::GetEnvironmentVariables('Process').Keys) {
        if ($key -match '^(LCA_|ELECTRON_|DSH_|NODE_OPTIONS$|NODE_PATH$)') {
            # A present but empty ELECTRON_RUN_AS_NODE can still change Electron startup.
            Remove-Item -LiteralPath ("Env:" + $key) -Force
        }
    }
    $env:LCA_DATA_DIR = $data
    $env:LCA_PROVIDERS_FILE = Join-Path $connections 'providers.json'
    $env:LCA_MCP_CONFIG = Join-Path $connections 'mcp.json'
    $env:LCA_CDP_PORT = '0'
    $env:LCA_MCP_PORT = '0'
    $env:LCA_RENDERER_PORT = '0'
    if ($CheckOnly) {
        [ordered]@{
            version = $manifest.appVersion
            executable = $exe
            data = $data
            isolated = ($env:LCA_DATA_DIR -eq $data -and $env:LCA_PROVIDERS_FILE -eq "$data\connections\providers.json" -and
                $env:LCA_MCP_CONFIG -eq "$data\connections\mcp.json" -and !(Test-Path Env:DSH_ROOT) -and
                !(Test-Path Env:ELECTRON_RUN_AS_NODE) -and !(Test-Path Env:LCA_TEST_SILENT) -and !(Test-Path Env:LCA_BOOTH))
        } | ConvertTo-Json -Compress
        return
    }
    Start-Process -FilePath $exe -WorkingDirectory $app -WindowStyle Normal
} catch {
    if ($CheckOnly) { throw }
    Add-Type -AssemblyName System.Windows.Forms
    [void][System.Windows.Forms.MessageBox]::Show('试用版本或独立书页目录无法核对。已停止启动，请保留现有资料，不要直接运行程序文件。', 'LCA 世界书试用')
    exit 1
}
