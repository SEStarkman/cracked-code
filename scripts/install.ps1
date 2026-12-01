# Installs the latest crackedcode release from source on Windows:
#   irm https://starklabs-crackedcode.web.app/install.ps1 | iex
# It clones https://github.com/SEStarkman/cracked-code into %USERPROFILE%\cracked-code
# (set CRACKEDCODE_DIR to change that), checks out the latest release tag,
# builds the editor and starts it. Set CRACKEDCODE_NO_START=1 to skip the start.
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

  # Same rule as scripts/node-support.mjs: Node.js 24 or later, except end-of-life
  # odd lines, and at least the latest security release on the 24 and 26 lines.
  $version = (& node -p "process.versions.node").Trim()
  $needed = "crackedcode needs Node.js 26.13.1 or later, or 24.22.3 or later on the 24.x line."
  $major = [int]$version.Split(".")[0]
  $floors = @{ 24 = [version]"24.22.3"; 26 = [version]"26.13.1" }
  if ($major -lt 24 -or $major -eq 25) { Fail "found Node.js $version. $needed" }
  if ($floors.ContainsKey($major) -and [version]$version -lt $floors[$major]) {
    Fail "found Node.js $version, which is missing security fixes. $needed"
  }

  # Every vX.Y.Z tag is a published stable release; pick the highest.
  $tags = & git ls-remote --tags --refs $Repo "refs/tags/v*"
  if ($LASTEXITCODE -ne 0) { Fail "could not list releases at $Repo." }
  $release = $tags |
    ForEach-Object { if ($_ -match "refs/tags/v(\d+\.\d+\.\d+)$") { [version]$Matches[1] } } |
    Sort-Object -Descending |
    Select-Object -First 1
  if (-not $release) { Fail "could not find a release at $Repo." }
  $tag = "v$release"

  $dir = if ($env:CRACKEDCODE_DIR) { $env:CRACKEDCODE_DIR } else { Join-Path $env:USERPROFILE "cracked-code" }
  if (Test-Path (Join-Path $dir ".git")) {
    $origin = (& git -C $dir remote get-url origin 2>$null)
    if ($origin -notmatch "SEStarkman/cracked-code") { Fail "$dir already exists and is not a crackedcode clone. Set CRACKEDCODE_DIR to another folder." }
    Write-Host "Updating $dir to crackedcode $release"
    # Without --force, a release tag that moved on GitHub stops the install.
    Run git @("-C", $dir, "fetch", "--quiet", "--tags", "origin")
  } elseif (Test-Path $dir) {
    Fail "$dir already exists. Set CRACKEDCODE_DIR to another folder."
  } else {
    Write-Host "Downloading crackedcode $release into $dir"
    Run git @("clone", "--quiet", $Repo, $dir)
  }
  & git -C $dir -c advice.detachedHead=false checkout --quiet $tag
  if ($LASTEXITCODE -ne 0) { Fail "could not check out $tag in $dir. Commit or discard local changes there, then run this again." }

  Push-Location $dir
  try {
    Write-Host "Building crackedcode. The first build takes a while."
    Run npm @("run", "desktop:install")
    if ($env:CRACKEDCODE_NO_START -eq "1") {
      Write-Host "Installed crackedcode $release. Start it with: cd `"$dir`"; npm run desktop"
      return
    }
    Write-Host "Starting crackedcode"
    Run npm @("run", "desktop")
    Write-Host "Installed crackedcode $release. Start it again later with: cd `"$dir`"; npm run desktop"
  } finally {
    Pop-Location
  }
}
