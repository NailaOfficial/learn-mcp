# Sets up the Cloudflare and Neon resources for one bootcamp step (16 to 21) and deploys it.
# Run it from the repo root in PowerShell:
#   .\docs\setup\setup-step.ps1 -Step 16
# After you have signed up on the sign-in page, seed the data:
#   .\docs\setup\setup-step.ps1 -Step 16 -Seed -Email you@example.com -EnterpriseEmail ent@example.com
# It is safe to run again: a stage that is already done is skipped.
# It never deletes anything and never prints a secret. Secrets go only into .dev.vars and Cloudflare.
param(
  [Parameter(Mandatory = $true)][ValidateRange(16, 21)][int]$Step,
  [switch]$Seed,
  [string]$Email,
  [string]$EnterpriseEmail
)

$ErrorActionPreference = "Continue"
$nn = "{0:D2}" -f $Step
$folders = @{
  16 = "step-16-security-hardening"; 17 = "step-17-testing-and-observability"; 18 = "step-18-deploy-and-test"
  19 = "step-19-generative-ui-dashboard"; 20 = "step-20-billing-and-distribution"; 21 = "step-21-capstone-mcp-app"
}
$prevFolders = @{
  16 = "step-15-events"; 17 = "step-16-security-hardening"; 18 = "step-17-testing-and-observability"
  19 = "step-18-deploy-and-test"; 20 = "step-19-generative-ui-dashboard"; 21 = "step-20-billing-and-distribution"
}
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$dir = Join-Path $repo $folders[$Step]
$prevDir = Join-Path $repo $prevFolders[$Step]
$worker = "learn-mcp-step-$nn"
$d1Name = "learn-mcp-auth-$nn"
$kvTitle = "learn-mcp-step-$nn-cache"
$hasQueues = $Step -le 20
$url = "https://$worker.naila-mcp.workers.dev"

function Say($t) { Write-Host $t -ForegroundColor Cyan }
function Stop-Here($t) { Write-Host "`nRUK GAYI: $t" -ForegroundColor Red; Write-Host "Is ke upar ka output (secrets ke bina) Claude ko bhej do." -ForegroundColor Yellow; exit 1 }
function Write-NoBom($path, $text) { [IO.File]::WriteAllText($path, $text, (New-Object Text.UTF8Encoding($false))) }
function New-Secret { $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b).TrimEnd("=").Replace("+", "-").Replace("/", "_") }
function Patch-Config($token, $value) {
  $p = Join-Path $dir "wrangler.jsonc"
  $t = [IO.File]::ReadAllText($p)
  if (-not $t.Contains($token)) { return $false }
  Write-NoBom $p ($t.Replace($token, $value)); return $true
}
function Json-Array($text) {
  $a = $text.IndexOf("["); $b = $text.LastIndexOf("]")
  if ($a -lt 0 -or $b -lt $a) { return @() }
  return @($text.Substring($a, $b - $a + 1) | ConvertFrom-Json)
}
function Has-Todo($token) { return ([IO.File]::ReadAllText((Join-Path $dir "wrangler.jsonc"))).Contains($token) }

if (-not (Test-Path $dir)) { Stop-Here "Folder nahi mila: $dir. Pehle GitHub Desktop mein Fetch aur Pull karo." }
Set-Location $dir
Say "== Step $nn ($worker), folder: $dir"

# ---------------------------------------------------------------- seed mode
if ($Seed) {
  if ($Step -eq 21) {
    Say "Seed: Stockroom Inventory ka sample data"
    if (-not $Email) { Stop-Here "-Email do (jis email se sign up kiya)" }
    npm run db:seed -- $Email
    if ($LASTEXITCODE -ne 0) { Stop-Here "db:seed fail hua" }
    if ($EnterpriseEmail) {
      Say "Seed: enterprise company ($EnterpriseEmail)"
      npm run db:seed -- $EnterpriseEmail --db enterprise
      if ($LASTEXITCODE -ne 0) { Stop-Here "enterprise seed fail hua" }
    }
  } else {
    if (-not $Email -or -not $EnterpriseEmail) { Stop-Here "-Email aur -EnterpriseEmail dono do (jin se sign up kiya)" }
    Say "Seed: shared company ($Email)"
    npm run db:seed -- $Email
    if ($LASTEXITCODE -ne 0) { Stop-Here "db:seed fail hua" }
    Say "Enterprise tier set"
    npm run tenant:set-tier -- $EnterpriseEmail enterprise
    if ($LASTEXITCODE -ne 0) { Stop-Here "tenant:set-tier fail hua" }
    Say "Seed: enterprise company"
    npm run db:seed -- $EnterpriseEmail --db enterprise
    if ($LASTEXITCODE -ne 0) { Stop-Here "enterprise seed fail hua" }
    Say "Embed (search ke liye), dono companies"
    # The embedding call goes over the network to Workers AI; a DNS hiccup is common, so try up to 3 times.
    $embedOk = $true
    foreach ($try in @(@($Email), @($EnterpriseEmail, "--db", "enterprise"))) {
      $done = $false
      for ($i = 1; $i -le 3 -and -not $done; $i++) {
        npm run embed -- @try
        if ($LASTEXITCODE -eq 0) { $done = $true } else { Write-Host "Embed fail hua (koshish $i/3), 5 second ruk kar dobara..." -ForegroundColor Yellow; Start-Sleep -Seconds 5 }
      }
      if (-not $done) { $embedOk = $false }
    }
    if (-not $embedOk) { Stop-Here "Embed 3 baar fail hua (network). Internet check karo aur wahi command dobara chalao" }
  }
  Say "`nSeed ho gaya. Ab Claude aur ChatGPT mein connector jodo: $url/mcp"
  exit 0
}

# ---------------------------------------------------------------- 1. install
if (-not (Test-Path (Join-Path $dir "node_modules"))) {
  Say "1/9 Packages install"
  $lock = Join-Path $prevDir "package-lock.json"
  if ((Test-Path $lock) -and -not (Test-Path (Join-Path $dir "package-lock.json"))) { Copy-Item $lock $dir }
  if (Test-Path (Join-Path $dir "package-lock.json")) { npm ci } else { npm install }
  if ($LASTEXITCODE -ne 0) { Stop-Here "npm install fail hua" }
} else { Say "1/9 Packages pehle se hain" }

npx wrangler whoami 2>&1 | Select-String "Account Name|@" | ForEach-Object { Write-Host $_.Line }

# ---------------------------------------------------------------- 2. D1
$tokD1 = "TODO-step-$nn-d1-id"
if (Has-Todo $tokD1) {
  Say "2/9 D1 database $d1Name"
  $dbs = Json-Array (npx wrangler d1 list --json 2>$null | Out-String)
  $found = $dbs | Where-Object { $_.name -eq $d1Name } | Select-Object -First 1
  if (-not $found) {
    "n" | npx wrangler d1 create $d1Name | Out-Null
    $dbs = Json-Array (npx wrangler d1 list --json 2>$null | Out-String)
    $found = $dbs | Where-Object { $_.name -eq $d1Name } | Select-Object -First 1
  }
  if (-not $found) { Stop-Here "D1 $d1Name nahi ban saka" }
  Patch-Config $tokD1 $found.uuid | Out-Null
  Write-Host "D1 id: $($found.uuid)"
} else { Say "2/9 D1 id pehle se likha hua hai" }

# ---------------------------------------------------------------- 3. KV
$tokKV = "TODO-step-$nn-kv-id"
if (Has-Todo $tokKV) {
  Say "3/9 KV namespace $kvTitle"
  $ns = Json-Array (npx wrangler kv namespace list 2>$null | Out-String)
  $found = $ns | Where-Object { $_.title -eq $kvTitle } | Select-Object -First 1
  if (-not $found) {
    "n" | npx wrangler kv namespace create $kvTitle | Out-Null
    $ns = Json-Array (npx wrangler kv namespace list 2>$null | Out-String)
    $found = $ns | Where-Object { $_.title -eq $kvTitle } | Select-Object -First 1
  }
  if (-not $found) { Stop-Here "KV $kvTitle nahi ban saka" }
  Patch-Config $tokKV $found.id | Out-Null
  Write-Host "KV id: $($found.id)"
} else { Say "3/9 KV id pehle se likha hua hai" }

# ---------------------------------------------------------------- 4. .dev.vars (Neon connection)
$devVars = Join-Path $dir ".dev.vars"
$needVars = $true
if (Test-Path $devVars) {
  $cur = [IO.File]::ReadAllText($devVars)
  if ($cur -notmatch "replace-with" -and $cur -match "DATABASE_URL=postgres") { $needVars = $false }
}
if ($needVars) {
  Say "4/9 Neon branch aur .dev.vars"
  $prevN = "{0:D2}" -f ($Step - 1)
  $parent = "step-$prevN"
  if ($Step -eq 21) { $parent = "main (jo khaali ho: koi tables nahi; capstone ka schema bilkul naya hai, purane step se mat nikalo)" }
  Write-Host ""
  Write-Host "Neon console kholo (jo project step-14 aur step-15 wala hai):" -ForegroundColor Yellow
  Write-Host "  1. Branches, Create branch: naam  step-$nn   parent  $parent"
  Write-Host "  2. Us branch par Connect: role neondb_owner, database neondb, Connection pooling OFF"
  Write-Host "  3. Connection string COPY karo (clipboard mein), yahan kuch paste mat karo"
  Read-Host "Copy kar liya? Enter dabao" | Out-Null
  $url0 = (Get-Clipboard | Out-String).Trim()
  if ($url0 -notmatch "^postgres(ql)?://neondb_owner:") {
    Write-Host "Clipboard mein sahi string nahi mili. Ab yahan paste karo (screen par nazar nahi aayega):" -ForegroundColor Yellow
    $sec = Read-Host -AsSecureString
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
    $url0 = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr).Trim()
  }
  if ($url0 -notmatch "^postgres(ql)?://neondb_owner:") { Stop-Here "Ye neondb_owner ki connection string nahi lagti" }
  $example = [IO.File]::ReadAllText((Join-Path $dir ".dev.vars.example"))
  $lines = $example -split "`r?`n" | ForEach-Object {
    if ($_ -match "^DATABASE_URL=") { "DATABASE_URL=$url0" }
    elseif ($_ -match "^BETTER_AUTH_SECRET=") { "BETTER_AUTH_SECRET=$(New-Secret)" }
    elseif ($_ -match "^REQUEST_STATE_SECRET=") { "REQUEST_STATE_SECRET=$(New-Secret)" }
    else { $_ }
  }
  Write-NoBom $devVars (($lines -join "`r`n") + "`r`n")
  Set-Clipboard -Value " "
  Write-Host ".dev.vars ban gayi (clipboard saaf kar diya)."
} else { Say "4/9 .dev.vars pehle se theek hai" }

# ---------------------------------------------------------------- 5. Neon migrations
Say "5/9 Neon migrations (sirf naye apply honge)"
npm run db:migrate
if ($LASTEXITCODE -ne 0) { Stop-Here "db:migrate fail hua (DATABASE_URL ya branch check karo)" }

# ---------------------------------------------------------------- 6. Hyperdrive
$tokH1 = "TODO-step-$nn-hyperdrive-id"
$tokH2 = "TODO-step-$nn-hyperdrive-enterprise-id"
if ((Has-Todo $tokH1) -or (Has-Todo $tokH2)) {
  Say "6/9 Hyperdrive (2 configs, caching off)"
  $out = (npm run db:connector 2>&1 | Out-String)
  Write-Host ($out -replace "postgres(ql)?://\S+", "[connection string hidden]")
  $ids = [regex]::Matches($out, '"id":\s*"([0-9a-f]{32})"') | ForEach-Object { $_.Groups[1].Value }
  if ($ids.Count -lt 2) { Stop-Here "Hyperdrive ids parse nahi hue. Agar configs ban gayi hon to 'npx wrangler hyperdrive list' ka output bhejo" }
  Patch-Config $tokH1 $ids[0] | Out-Null
  Patch-Config $tokH2 $ids[1] | Out-Null
  Write-Host "Hyperdrive ids: $($ids[0]) , $($ids[1])"
} else { Say "6/9 Hyperdrive ids pehle se likhe hain" }

# ---------------------------------------------------------------- 7. Queues
if ($hasQueues) {
  Say "7/9 Queues (4)"
  foreach ($q in @("order-imports", "order-imports-dlq", "events", "events-dlq")) {
    $name = "learn-mcp-step-$nn-$q"
    $o = (npx wrangler queues create $name 2>&1 | Out-String)
    if ($o -match "already exists|already taken|11009") { Write-Host "$name pehle se hai" } elseif ($LASTEXITCODE -ne 0) { Stop-Here "Queue $name nahi bani: $o" } else { Write-Host "$name bani" }
  }
} else { Say "7/9 Is step mein queues nahi hain" }

# ---------------------------------------------------------------- 8. D1 migrations + deploy
Say "8/9 D1 migrations (sign-in tables)"
cmd /c "echo y| npx wrangler d1 migrations apply $d1Name --remote"
if ($LASTEXITCODE -ne 0) { Stop-Here "D1 migrations fail hui" }

Say "   Deploy"
npm run deploy
if ($LASTEXITCODE -ne 0) { Stop-Here "deploy fail hua" }

# ---------------------------------------------------------------- 9. Worker secrets
Say "9/9 Worker secrets (BETTER_AUTH_SECRET, REQUEST_STATE_SECRET), wahi jo .dev.vars mein hain"
$vars = [IO.File]::ReadAllText($devVars)
foreach ($name in @("BETTER_AUTH_SECRET", "REQUEST_STATE_SECRET")) {
  $m = [regex]::Match($vars, "(?m)^$name=(.+?)\s*$")
  if (-not $m.Success) { Stop-Here "$name .dev.vars mein nahi mila" }
  $tmp = [IO.Path]::GetTempFileName()
  [IO.File]::WriteAllText($tmp, $m.Groups[1].Value)
  cmd /c "type `"$tmp`" | npx wrangler secret put $name"
  $code = $LASTEXITCODE
  Remove-Item $tmp -Force
  if ($code -ne 0) { Stop-Here "secret $name set nahi hua" }
}

Write-Host ""
Say "Ho gaya. Worker: $url"
Write-Host "Ab browser mein sign up karo: $url/sign-in"
if ($Step -eq 21) {
  Write-Host "Phir: .\docs\setup\setup-step.ps1 -Step 21 -Seed -Email apni-email@example.com"
} else {
  Write-Host "Do accounts (naila-step$nn@example.com aur naila-step$nn-ent@example.com), phir:"
  Write-Host ".\docs\setup\setup-step.ps1 -Step $nn -Seed -Email naila-step$nn@example.com -EnterpriseEmail naila-step$nn-ent@example.com"
}
Write-Host "GitHub Desktop mein wrangler.jsonc (ids) commit kar dena."
