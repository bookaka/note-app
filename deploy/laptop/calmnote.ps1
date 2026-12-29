<#
Runs calmnote (API, database, embedding service, Caddy with the web version, Cloudflare Tunnel) on
this Windows laptop with Docker Desktop. See README.md in this folder.

  .\calmnote.ps1 init            .env from .env.example, with new secrets (once)
  .\calmnote.ps1 build           the web files and both images, on this machine
  .\calmnote.ps1 up              start everything (the tunnel too when TUNNEL_TOKEN is set)
  .\calmnote.ps1 down            stop everything (the data stays in the Docker volumes)
  .\calmnote.ps1 ps | logs [service] | health
  .\calmnote.ps1 update          backup, build, up: after `git pull`
  .\calmnote.ps1 backup          database, audit file and attachments to BACKUP_DIR
  .\calmnote.ps1 install-tasks   a daily backup at 03:00 (Task Scheduler) and Docker Desktop at sign-in
  .\calmnote.ps1 admin <args>    the API's admin commands, e.g. admin bootstrap --email you@example.com
#>
param(
    [Parameter(Position = 0)][string]$Command = "help",
    [Parameter(Position = 1, ValueFromRemainingArguments = $true)][string[]]$Rest = @()
)
$ErrorActionPreference = "Stop"
$here = $PSScriptRoot
$repo = (Resolve-Path (Join-Path $here "..\..")).Path
$envFile = Join-Path $here ".env"

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    $env:Path += ";$env:LOCALAPPDATA\Programs\DockerDesktop\resources\bin;C:\Program Files\Docker\Docker\resources\bin"
}

function Read-EnvFile {
    $values = @{}
    if (Test-Path $envFile) {
        foreach ($line in [IO.File]::ReadAllLines($envFile)) {
            if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$') { $values[$Matches[1]] = $Matches[2] }
        }
    }
    return $values
}

function Get-EnvValue([string]$name, [string]$default = "") {
    $v = (Read-EnvFile)[$name]
    if ([string]::IsNullOrWhiteSpace($v)) { return $default }
    return $v.Trim()
}

function New-Secret([int]$bytes) {
    $b = New-Object byte[] $bytes
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
    return $b
}

function Invoke-Compose {
    $profileArgs = @()
    if (Get-EnvValue "TUNNEL_TOKEN") { $profileArgs = @("--profile", "tunnel") }
    $all = @("compose", "--project-name", "calmnote", "--project-directory", $here, "--env-file", $envFile,
        "-f", (Join-Path $here "..\production\docker-compose.yml"),
        "-f", (Join-Path $here "docker-compose.laptop.yml")) + $profileArgs + $args
    # Windows PowerShell turns a native program's stderr into an error when output is redirected
    # (the scheduled backup's log): judge docker by its exit code only.
    $ErrorActionPreference = "Continue"
    & docker @all
    if ($LASTEXITCODE -ne 0) { throw "docker $($args -join ' ') failed ($LASTEXITCODE)" }
}

function Assert-Ready {
    if (-not (Test-Path $envFile)) { throw "no .env yet: run .\calmnote.ps1 init" }
    & docker info --format "{{.ServerVersion}}" *> $null
    if ($LASTEXITCODE -ne 0) {
        Write-Host "starting Docker Desktop..."
        Start-Process "$env:LOCALAPPDATA\Programs\DockerDesktop\Docker Desktop.exe"
        for ($i = 0; $i -lt 60; $i++) {
            Start-Sleep 5
            & docker info --format "{{.ServerVersion}}" *> $null
            if ($LASTEXITCODE -eq 0) { return }
        }
        throw "Docker Desktop did not start"
    }
}

function Invoke-Init {
    if (-not (Test-Path $envFile)) { Copy-Item (Join-Path $here ".env.example") $envFile }
    $text = [IO.File]::ReadAllText($envFile)
    if ($text -match '(?m)^POSTGRES_PASSWORD=\s*$') {
        $hex = -join ((New-Secret 24) | ForEach-Object { $_.ToString("x2") })
        $text = $text -replace '(?m)^POSTGRES_PASSWORD=\s*$', "POSTGRES_PASSWORD=$hex"
    }
    if ($text -match '(?m)^JWT_SIGNING_KEY=\s*$') {
        $key = [Convert]::ToBase64String((New-Secret 32))
        $text = $text -replace '(?m)^JWT_SIGNING_KEY=\s*$', "JWT_SIGNING_KEY=$key"
    }
    [IO.File]::WriteAllText($envFile, $text, (New-Object Text.UTF8Encoding $false))
    # only this Windows user may read it
    & icacls $envFile /inheritance:r /grant:r "$($env:USERNAME):(R,W)" *> $null
    Write-Host ".env ready: $envFile"
    Write-Host "Copy POSTGRES_PASSWORD and JWT_SIGNING_KEY into a password manager now."
}

function Invoke-Build {
    Assert-Ready
    $api = Get-EnvValue "API_HOST" "api.calmnote.me"
    Write-Host "building the web files for https://$api"
    $env:WEB_API_URL = "https://$api"
    Push-Location $repo
    try {
        & node scripts/build-web.mjs
        if ($LASTEXITCODE -ne 0) { throw "web build failed" }
    } finally { Pop-Location; Remove-Item Env:WEB_API_URL }
    Invoke-Compose build api caddy
}

function Invoke-Health {
    $api = Get-EnvValue "API_HOST" "api.calmnote.me"
    $web = Get-EnvValue "WEB_HOST" "calmnote.me"
    try {
        $r = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:8088/health" -Headers @{ Host = $api } -TimeoutSec 10
        Write-Host "local api:  $($r.StatusCode) $($r.Content)"
    } catch { Write-Host "local api:  FAILED $($_.Exception.Message)" }
    try {
        $r = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:8088/" -Headers @{ Host = $web } -TimeoutSec 10
        Write-Host "local web:  $($r.StatusCode)"
    } catch { Write-Host "local web:  FAILED $($_.Exception.Message)" }
    if (Get-EnvValue "TUNNEL_TOKEN") {
        try {
            $r = Invoke-WebRequest -UseBasicParsing -Uri "https://$api/health" -TimeoutSec 15
            Write-Host "public api: $($r.StatusCode) $($r.Content)"
        } catch { Write-Host "public api: FAILED $($_.Exception.Message)" }
    } else { Write-Host "public:     no TUNNEL_TOKEN yet" }
}

function Invoke-Backup {
    Assert-Ready
    $root = Get-EnvValue "BACKUP_DIR" "D:\calmnote-backups"
    $keep = [int](Get-EnvValue "BACKUP_KEEP_DAYS" "14")
    if ($keep -lt 7) { throw "BACKUP_KEEP_DAYS below 7 would leave too little to go back to" }
    $stamp = (Get-Date).ToUniversalTime().ToString("yyyyMMddTHHmmssZ")
    $dir = Join-Path $root $stamp
    New-Item -ItemType Directory -Force $dir | Out-Null

    Write-Host "backup: dumping the database"
    # dump inside the container and copy the file out: a PowerShell pipe would corrupt binary output
    Invoke-Compose exec -T db pg_dump --format=custom --no-owner --no-acl -U note -d note -f /tmp/db.dump
    Invoke-Compose exec -T db pg_restore --list /tmp/db.dump *> $null
    Invoke-Compose cp db:/tmp/db.dump (Join-Path $dir "db.dump")
    Invoke-Compose exec -T db rm -f /tmp/db.dump
    if ((Get-Item (Join-Path $dir "db.dump")).Length -le 1024) { throw "the dump is suspiciously small" }

    Write-Host "backup: audit file and attachments"
    # the database's image has tar; nothing new to download
    $image =(& docker inspect calmnote-db-1 --format "{{.Config.Image}}")
    $ErrorActionPreference = "Continue"
    foreach ($vol in @("auditlog", "attachments")) {
        & docker run --rm --network none -v "calmnote_${vol}:/v:ro" -v "${dir}:/out" --entrypoint tar $image czf "/out/$vol.tgz" -C /v .
        if ($LASTEXITCODE -ne 0) { throw "could not archive the $vol volume" }
    }
    $ErrorActionPreference = "Stop"

    $sums = Get-ChildItem $dir -File | Where-Object Name -ne "SHA256SUMS" | ForEach-Object {
        "$((Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower())  $($_.Name)"
    }
    [IO.File]::WriteAllLines((Join-Path $dir "SHA256SUMS"), [string[]]$sums)

    $copy = Get-EnvValue "BACKUP_COPY_DIR"
    if ($copy) {
        Write-Host "backup: copying to $copy"
        New-Item -ItemType Directory -Force $copy | Out-Null
        Copy-Item -Recurse $dir (Join-Path $copy $stamp)
    }

    $limit = (Get-Date).AddDays(-$keep)
    foreach ($base in @($root, $copy)) {
        if (-not $base -or -not (Test-Path $base)) { continue }
        Get-ChildItem $base -Directory | Where-Object { $_.Name -match '^\d{8}T\d{6}Z$' -and $_.CreationTime -lt $limit } |
            ForEach-Object { Remove-Item -Recurse -Force $_.FullName }
    }
    Write-Host "backup: done ($dir)"
}

function Invoke-InstallTasks {
    $action = New-ScheduledTaskAction -Execute "powershell.exe" `
        -Argument "-NoProfile -ExecutionPolicy Bypass -Command `"& '$PSCommandPath' backup *>&1 | Out-File -Append -Encoding utf8 '$here\backup.log'`""
    $trigger = New-ScheduledTaskTrigger -Daily -At 3am
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -WakeToRun -ExecutionTimeLimit (New-TimeSpan -Hours 1)
    Register-ScheduledTask -TaskName "calmnote-backup" -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
    Write-Host "Task Scheduler: calmnote-backup every day at 03:00 (log: $here\backup.log)"

    # Docker Desktop at sign-in; the containers come back by themselves (restart: unless-stopped)
    $settingsFile = "$env:APPDATA\Docker\settings-store.json"
    if (Test-Path $settingsFile) {
        $s = Get-Content -Raw $settingsFile | ConvertFrom-Json
        $s | Add-Member -NotePropertyName AutoStart -NotePropertyValue $true -Force
        [IO.File]::WriteAllText($settingsFile, ($s | ConvertTo-Json -Depth 20), (New-Object Text.UTF8Encoding $false))
        Write-Host "Docker Desktop: starts at sign-in"
    }
}

switch ($Command) {
    "init" { Invoke-Init }
    "build" { Invoke-Build }
    "up" { Assert-Ready; Invoke-Compose up -d --remove-orphans; Invoke-Compose ps }
    "down" { Assert-Ready; Invoke-Compose down }
    "ps" { Assert-Ready; Invoke-Compose ps }
    "logs" { Assert-Ready; Invoke-Compose logs --tail 200 @Rest }
    "health" { Invoke-Health }
    "backup" { Invoke-Backup }
    "update" { Invoke-Backup; Invoke-Build; Invoke-Compose up -d --remove-orphans; Invoke-Health }
    "install-tasks" { Invoke-InstallTasks }
    "admin" { Assert-Ready; Invoke-Compose exec api /api admin @Rest }
    default { Get-Help $PSCommandPath; Write-Host (Get-Content $PSCommandPath -TotalCount 16 | Select-Object -Skip 1 | Out-String) }
}
