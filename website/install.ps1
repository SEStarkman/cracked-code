# Installs crackedcode from source on Windows:
#   irm https://starklabs-crackedcode.web.app/install.ps1 | iex
# It clones https://github.com/SEStarkman/cracked-code into %USERPROFILE%\cracked-code
# (set CRACKEDCODE_DIR to change that), builds the editor and starts it.
& {
  $ErrorActionPreference = "Stop"
  $Repo = "https://github.com/SEStarkman/cracked-code.git"
  $Docs = "https://github.com/SEStarkman/cracked-code/blob/main/docs/releases.md#build-tools"

  function Fail($Message) { throw "crackedcode install: $Message" }
  function Has($Name) { [bool](Get-Command $Name -ErrorAction SilentlyContinue) }
  function Run($File, [string[]]$Arguments) {
    & $File @Arguments
    if ($LASTEXITCODE -ne 0) { Fail "$File $($Arguments -join ' ') failed with exit code $LASTEXITCODE." }
  }

  $missing = @()
  foreach ($tool in "git", "node", "npm") { if (-not (Has $tool)) { $missing += $tool } }
  if (-not ((Has "python") -or (Has "py"))) { $missing += "python" }
  if ($missing.Count) { Fail "missing: $($missing -join ', '). Install them and the Visual Studio C++ build tools, then run this again. See $Docs" }

  $version = (& node -p "process.versions.node").Trim()
  $parts = $version.Split(".")
  if ([int]$parts[0] -ne 24 -or [int]$parts[1] -lt 18) {
    Fail "found Node.js $version. crackedcode needs Node.js 24.18 or a later 24.x release."
  }

  $dir = if ($env:CRACKEDCODE_DIR) { $env:CRACKEDCODE_DIR } else { Join-Path $env:USERPROFILE "cracked-code" }
  if (Test-Path (Join-Path $dir ".git")) {
    $origin = (& git -C $dir remote get-url origin 2>$null)
    if ($origin -notmatch "SEStarkman/cracked-code") { Fail "$dir already exists and is not a crackedcode clone. Set CRACKEDCODE_DIR to another folder." }
    Write-Host "Updating $dir"
    Run git @("-C", $dir, "pull", "--ff-only")
  } elseif (Test-Path $dir) {
    Fail "$dir already exists. Set CRACKEDCODE_DIR to another folder."
  } else {
    Write-Host "Cloning crackedcode into $dir"
    Run git @("clone", $Repo, $dir)
  }

  Push-Location $dir
  try {
    Write-Host "Building crackedcode. The first build takes a while."
    Run npm @("run", "desktop:install")
    Write-Host "Starting crackedcode"
    Run npm @("run", "desktop")
    Write-Host "Installed. Start it again later with: cd `"$dir`"; npm run desktop"
  } finally {
    Pop-Location
  }
}
