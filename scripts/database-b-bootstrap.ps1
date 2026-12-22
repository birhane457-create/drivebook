# Database B -- Clean Bootstrap Validation Script
# C3-0E Stage 6 verification gate
#
# BOOTSTRAP SEQUENCE
#   The chain has a known ordering problem:
#     20260115000001_add_customer_soft_delete  -- runs first; unguarded ALTER TABLE
#     20260816074701_add_user_provider_id      -- CREATE TABLE "Customer" (full structure)
#
#   On a clean database, the January migration fails because Customer does not
#   yet exist. The resolution (stub-and-swap):
#
#   Step A: Pre-create a minimal Customer stub (enough columns for the January
#           ALTER TABLE and CREATE INDEX statements to succeed).
#   Step B: Apply the January migration SQL directly against the stub.
#   Step C: Use prisma migrate resolve --applied to record it as applied externally.
#   Step D: Drop the stub so the August migration can CREATE TABLE Customer cleanly.
#   Step E: Run prisma migrate deploy for the remaining 61 migrations.
#           The August migration creates Customer with full production structure.
#   Step F: Apply the drift-alignment script.
#
# USAGE
#   powershell -ExecutionPolicy Bypass -File scripts\database-b-bootstrap.ps1

$CONTAINER    = "drivebook-db-b"
$PORT         = 5444
$PG_USER      = "postgres"
$PG_PASSWORD  = "dbpassword"
$DB_NAME      = "drivebook_db_b"
$DATABASE_URL = "postgresql://${PG_USER}:${PG_PASSWORD}@localhost:${PORT}/${DB_NAME}?schema=public"
$failures     = 0
$JAN_MIGRATION = "20260115000001_add_customer_soft_delete"

$scriptDir   = Split-Path -Parent $MyInvocation.MyCommand.Path
$projectRoot = Resolve-Path (Join-Path $scriptDir "..")
$envPath     = Join-Path $projectRoot ".env"
$envExistedBefore   = Test-Path $envPath
$originalEnvContent = if ($envExistedBefore) { Get-Content $envPath -Raw -Encoding UTF8 } else { $null }

function Write-Step([string]$msg) { Write-Host ""; Write-Host "=== $msg ===" -ForegroundColor Cyan }
function Write-Pass([string]$msg) { Write-Host "  PASS  $msg" -ForegroundColor Green }
function Write-Fail([string]$msg) { Write-Host "  FAIL  $msg" -ForegroundColor Red; $script:failures++ }
function Write-Info([string]$msg) { Write-Host "        $msg" -ForegroundColor Gray }

function RunSQLFile([string]$sqlFile) {
    # Pipe a local SQL file into the container via stdin
    $output = Get-Content $sqlFile -Raw -Encoding UTF8 | docker exec -i $CONTAINER psql -U $PG_USER -d $DB_NAME 2>&1
    return $output
}

function RunSQLText([string]$sql) {
    # Write to temp file, pipe to container
    $tmp = [System.IO.Path]::GetTempFileName()
    [System.IO.File]::WriteAllText($tmp, $sql, [System.Text.Encoding]::UTF8)
    $output = Get-Content $tmp -Raw -Encoding UTF8 | docker exec -i $CONTAINER psql -U $PG_USER -d $DB_NAME -tA 2>&1
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
    return ("$output").Trim()
}

function Set-TempEnv {
    $content = "DATABASE_URL=$DATABASE_URL`nDIRECT_URL=$DATABASE_URL`n"
    [System.IO.File]::WriteAllText($script:envPath, $content, [System.Text.Encoding]::UTF8)
}

function Restore-Env {
    if ($script:envExistedBefore) {
        [System.IO.File]::WriteAllText($script:envPath, $script:originalEnvContent, [System.Text.Encoding]::UTF8)
        Write-Info "Restored original .env"
    } else {
        Remove-Item $script:envPath -Force -ErrorAction SilentlyContinue
        Write-Info "Removed temporary .env"
    }
}

function Abort([string]$msg) {
    Write-Host "  ABORT  $msg" -ForegroundColor Red
    Restore-Env
    docker rm -f $CONTAINER 2>&1 | Out-Null
    exit 1
}

# ---- 0. Pre-flight cleanup --------------------------------------------------
Write-Step "0. Pre-flight cleanup"
$existing = docker ps -a --filter "name=^/${CONTAINER}$" --format "{{.Names}}" 2>&1
if ("$existing" -match $CONTAINER) {
    Write-Info "Removing existing container $CONTAINER"
    docker rm -f $CONTAINER 2>&1 | Out-Null
}
Write-Pass "No leftover container"

# ---- 1. Image version -------------------------------------------------------
Write-Step "1. PostgreSQL image version"
$pgVerLine = docker run --rm postgres:14-alpine postgres --version 2>&1
Write-Info "$pgVerLine"
Write-Pass "Image: postgres:14-alpine"

# ---- 2. Start container -----------------------------------------------------
Write-Step "2. Start disposable container on port $PORT"
docker run -d --name $CONTAINER -e POSTGRES_USER=$PG_USER -e POSTGRES_PASSWORD=$PG_PASSWORD -e POSTGRES_DB=$DB_NAME -p "${PORT}:5432" postgres:14-alpine 2>&1 | Out-Null
Write-Pass "Container started: $CONTAINER"

# ---- 3. Wait for ready -------------------------------------------------------
Write-Step "3. Wait for database to be ready"
$ready = $false
for ($i = 1; $i -le 30; $i++) {
    Start-Sleep -Seconds 1
    $result = docker exec $CONTAINER pg_isready -U $PG_USER -d $DB_NAME 2>&1
    if ("$result" -match "accepting connections") { $ready = $true; Write-Pass "Ready after ${i}s"; break }
    Write-Info "Waiting... ($i/30)"
}
if (-not $ready) { Abort "Database not ready after 30s" }

# ---- 4A. Customer stub -------------------------------------------------------
# Minimal table so the unguarded January migration's ALTER TABLE and
# CREATE INDEX statements can execute successfully.
Write-Step "4A. Pre-create Customer stub"
$stubSQL = @'
CREATE TABLE "Customer" (
    "id"                  TEXT NOT NULL,
    "email"               TEXT NOT NULL,
    "status"              TEXT NOT NULL DEFAULT 'ACTIVE',
    "preferredProviderId" TEXT,
    CONSTRAINT "Customer_pkey" PRIMARY KEY ("id")
);
'@
$r = RunSQLText $stubSQL
Write-Info "$r"
if ("$r" -match "ERROR") { Abort "Customer stub creation failed" }
Write-Pass "Customer stub created"

$check = RunSQLText "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='public' AND table_name='Customer'"
Write-Info "Customer count in information_schema: $check"
if ("$check" -ne "1") { Abort "Stub verification failed: count=$check" }
Write-Pass "Stub verified via information_schema"

# ---- 4B. Apply January migration SQL directly --------------------------------
Write-Step "4B. Apply January migration SQL directly against stub"
$janMigPath = Join-Path $projectRoot "prisma/migrations/$JAN_MIGRATION/migration.sql"
$r = RunSQLFile $janMigPath
Write-Info "$r"
if ("$r" -match "ERROR") { Abort "January migration SQL failed" }
Write-Pass "January migration SQL applied to stub"

$idx1 = RunSQLText "SELECT COUNT(*) FROM pg_indexes WHERE schemaname='public' AND indexname='Customer_preferredProviderId_deletedAt_idx'"
$idx2 = RunSQLText "SELECT COUNT(*) FROM pg_indexes WHERE schemaname='public' AND indexname='Customer_email_deletedAt_idx'"
Write-Info "Customer_preferredProviderId_deletedAt_idx count: $idx1"
Write-Info "Customer_email_deletedAt_idx count: $idx2"
if ("$idx1" -ne "1") { Abort "Index 1 not created by January migration" }
if ("$idx2" -ne "1") { Abort "Index 2 not created by January migration" }
Write-Pass "Both soft-delete indexes confirmed on stub"

# ---- 4C. Record January migration as applied-externally ----------------------
Write-Step "4C. Mark January migration as applied in _prisma_migrations"
Set-TempEnv
$resolveOutput = npx prisma migrate resolve --applied $JAN_MIGRATION 2>&1
$resolveExit   = $LASTEXITCODE
Restore-Env
foreach ($line in $resolveOutput) { Write-Info "$line" }
if ($resolveExit -ne 0) { Abort "prisma migrate resolve exited $resolveExit" }
Write-Pass "January migration recorded as applied-externally"

# ---- 4D. Drop stub -----------------------------------------------------------
# August migration creates Customer with full structure. It does not drop it
# first (Customer didn't exist in tracked history before that migration).
# Drop the stub now so it can CREATE TABLE "Customer" cleanly.
Write-Step "4D. Drop Customer stub"
$r = RunSQLText 'DROP TABLE "Customer";'
Write-Info "$r"
if ("$r" -match "ERROR") { Abort "Customer stub drop failed: $r" }
Write-Pass "Customer stub dropped -- August migration will create it properly"

# ---- 5. prisma migrate deploy -----------------------------------------------
Write-Step "5. Run prisma migrate deploy (remaining 61 migrations)"
Set-TempEnv
$migrateOutput = npx prisma migrate deploy 2>&1
$migrateExit   = $LASTEXITCODE
Restore-Env
foreach ($line in $migrateOutput) { Write-Info "$line" }
if ($migrateExit -ne 0) { Abort "prisma migrate deploy exited $migrateExit" }
Write-Pass "prisma migrate deploy succeeded"

# ---- 6. Drift-alignment script ----------------------------------------------
Write-Step "6. Apply drift-alignment script"
$driftFile = Join-Path $scriptDir "test-db-drift-alignment.sql"
$r = RunSQLFile $driftFile
Write-Info "$r"
if ("$r" -match "ERROR:") { Abort "Drift script failed: $r" }
Write-Pass "Drift-alignment script applied"

# ---- 7. Verification points -------------------------------------------------
Write-Step "7. Verification -- 8 points"

# V1: PostgreSQL major version is 14
$pgVer = RunSQLText "SELECT substring(version() FROM 'PostgreSQL ([0-9]+\.[0-9]+)')"
if ("$pgVer" -match "^14\.") {
    Write-Pass "V1: PostgreSQL version 14  ($pgVer)"
} else {
    Write-Fail "V1: Expected PG 14, got: $pgVer"
}

# V2: prisma reports 0 pending migrations
Write-Info "Running prisma migrate status..."
Set-TempEnv
$prismaStatus = npx prisma migrate status 2>&1
$statusExit   = $LASTEXITCODE
Restore-Env
$statusText = $prismaStatus -join " "
if ($statusExit -eq 0 -and $statusText -notmatch "not yet applied") {
    Write-Pass "V2: Prisma reports 0 pending migrations"
} else {
    Write-Fail "V2: Prisma reports pending migrations or non-zero exit ($statusExit)"
    foreach ($line in $prismaStatus) { Write-Info "$line" }
}

# V3: Customer has the complete expected final structure
# Split on comma to get exact column names; compare sets, not substrings.
$customerColsRaw = RunSQLText @"
SELECT string_agg(column_name, ',' ORDER BY column_name)
FROM information_schema.columns
WHERE table_schema='public' AND table_name='Customer'
"@
$actualCols = $customerColsRaw -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne '' } | Sort-Object
$expected = @("businessId","createdAt","defaultPickupAddress","defaultPickupLat","defaultPickupLng",
              "deletedAt","deletedBy","email","id","name","notes","phone",
              "preferredProviderId","status","updatedAt","userId") | Sort-Object
$missing  = $expected | Where-Object { $actualCols -cnotcontains $_ }
$extra    = $actualCols | Where-Object { $expected -cnotcontains $_ }
if ($missing.Count -eq 0 -and $extra.Count -eq 0) {
    Write-Pass "V3: Customer has exactly $($expected.Count) expected columns (exact set match)"
    Write-Info "Columns: $($actualCols -join ', ')"
} elseif ($missing.Count -gt 0) {
    Write-Fail "V3: Customer missing columns: $($missing -join ', ')"
    Write-Info "Present: $($actualCols -join ', ')"
} else {
    Write-Fail "V3: Customer has unexpected extra columns: $($extra -join ', ')"
    Write-Info "Present: $($actualCols -join ', ')"
}

# V4: Provider.minAdvanceHours column default is 2
$minAdvDefault = RunSQLText @"
SELECT column_default FROM information_schema.columns
WHERE table_schema='public' AND table_name='Provider' AND column_name='minAdvanceHours'
"@
if ("$minAdvDefault" -match "^2$") {
    Write-Pass "V4: Provider.minAdvanceHours default = 2"
} else {
    Write-Fail "V4: Provider.minAdvanceHours default = '$minAdvDefault' (expected 2)"
}

# V5: Provider_businessId_idx exists
$bizIdx = RunSQLText @"
SELECT COUNT(*) FROM pg_indexes
WHERE schemaname='public' AND indexname='Provider_businessId_idx'
"@
if ("$bizIdx" -eq "1") {
    Write-Pass "V5: Provider_businessId_idx exists"
} else {
    Write-Fail "V5: Provider_businessId_idx absent"
}

# V6a: Customer_preferredProviderId_deletedAt_idx
$sdIdx1 = RunSQLText @"
SELECT COUNT(*) FROM pg_indexes
WHERE schemaname='public' AND indexname='Customer_preferredProviderId_deletedAt_idx'
"@
if ("$sdIdx1" -eq "1") {
    Write-Pass "V6a: Customer_preferredProviderId_deletedAt_idx exists"
} else {
    Write-Fail "V6a: Customer_preferredProviderId_deletedAt_idx absent"
}

# V6b: Customer_email_deletedAt_idx
$sdIdx2 = RunSQLText @"
SELECT COUNT(*) FROM pg_indexes
WHERE schemaname='public' AND indexname='Customer_email_deletedAt_idx'
"@
if ("$sdIdx2" -eq "1") {
    Write-Pass "V6b: Customer_email_deletedAt_idx exists"
} else {
    Write-Fail "V6b: Customer_email_deletedAt_idx absent"
}

# V7: applied migration count matches directory count
# Note: the January migration was applied externally via migrate resolve.
# Prisma records it with applied_steps_count=0 but finished_at set.
# Count all migrations with a finished_at timestamp (applied by any means).
$migCount = RunSQLText @"
SELECT COUNT(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL
"@
$dirCount = (Get-ChildItem (Join-Path $projectRoot "prisma/migrations") -Directory).Count
Write-Info "Directories on disk: $dirCount  |  Finished in DB: $migCount"
if ([int]"$migCount" -eq $dirCount) {
    Write-Pass "V7: Finished migrations ($migCount) matches directories ($dirCount)"
} else {
    Write-Fail "V7: Mismatch -- $migCount finished vs $dirCount on disk"
    $pending = RunSQLText @"
SELECT migration_name FROM _prisma_migrations
WHERE finished_at IS NULL
ORDER BY migration_name
"@
    if ("$pending") { Write-Info "Not finished: $pending" }
}

# V8: PlatformSettings.saasPaymentsEnabled default is false
$saasDefault = RunSQLText @"
SELECT column_default FROM information_schema.columns
WHERE table_schema='public' AND table_name='PlatformSettings' AND column_name='saasPaymentsEnabled'
"@
if ("$saasDefault" -match "false") {
    Write-Pass "V8: PlatformSettings.saasPaymentsEnabled default = false"
} else {
    Write-Fail "V8: saasPaymentsEnabled default = '$saasDefault' (expected false)"
}

# ---- 8. Teardown ------------------------------------------------------------
Write-Step "8. Teardown"
docker rm -f $CONTAINER 2>&1 | Out-Null
Write-Pass "Container $CONTAINER removed"

# ---- Summary ----------------------------------------------------------------
Write-Host ""
if ($failures -eq 0) {
    Write-Host "DATABASE B BOOTSTRAP: ALL VERIFICATION POINTS PASSED" -ForegroundColor Green
    exit 0
} else {
    Write-Host "DATABASE B BOOTSTRAP: $failures VERIFICATION POINT(S) FAILED" -ForegroundColor Red
    exit 1
}
