$ErrorActionPreference = "Stop"

function Find-GhExe {
  $cmd = Get-Command gh -ErrorAction SilentlyContinue
  if ($cmd -and (Test-Path $cmd.Source)) { return $cmd.Source }
  $candidates = @(
    "C:\Program Files\GitHub CLI\gh.exe",
    "C:\Program Files\GitHub CLI\bin\gh.exe",
    (Join-Path $env:LOCALAPPDATA "Programs\GitHub CLI\bin\gh.exe"),
    (Join-Path $env:LOCALAPPDATA "Programs\GitHub CLI\gh.exe")
  )
  foreach ($p in $candidates) {
    if ($p -and (Test-Path $p)) { return $p }
  }
  return $null
}

$ghExe = Find-GhExe
if (-not $ghExe) {
  Write-Error "未找到 GitHub CLI (gh.exe)。请先安装 GitHub.cli 后重试。"
  exit 1
}

Write-Host "使用 GitHub CLI: $ghExe" -ForegroundColor Cyan
Write-Host "即将打开浏览器进行 GitHub OAuth 授权登录（凭据仅存放在 Windows 系统凭据管理器，不写明文配置）..." -ForegroundColor Green

& $ghExe auth login --hostname github.com --git-protocol https --web --scopes "repo,workflow,read:org,gist,project,read:project,notifications,delete_repo"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "正在配置 git HTTPS 免密凭据联动..." -ForegroundColor Cyan
& $ghExe auth setup-git --hostname github.com

Write-Host "`n正在运行 agy-github 自检 (github_doctor)..." -ForegroundColor Cyan
& node (Join-Path $PSScriptRoot "scripts\mcp-server.mjs") --cli doctor
