# Scenario B: existing database with Stage 6 already applied,
# then booking_lifecycle_proofs introduced as pending.
# Verifies Prisma applies the lifecycle migration without re-running Stage 6.

$CONTAINER   = "drivebook-scenario-b"
$PORT        = 5448
$PG_USER     = "postgres"
$PG_PASSWORD = "dbpassword"
$DB_NAME     = "drivebook_scenario_b"
$MAIN_REPO   = "e:\DOC\flowstate-wms\drivebook-s2"
$AI_REPO     = "e:\DOC\flowstate-wms\drivebook-ai-integration"
$DATABASE_URL = "postgresql://${PG_USER}:${PG_PASSWORD}@localhost:${PORT}/${DB_NAME}?schema=public"

$envPath = Join-Path $MAIN_REPO ".env"
$envExistedBefore   = Test-Path $envPath
$originalEnvContent = if ($envExistedBefore) { Get-Content $envPath -Raw -Encoding UTF8 } else { $null }

function Write-Step([string]$msg) { Write-Host ""; Write-Host "=== $msg ===" -ForegroundColor Cyan }
function Write-Pass([string]$msg) { Write-Host "  PASS  $msg" -ForegroundColor Green }
function Write-Fail([string]$msg) { Write-Host "  FAIL  $msg" -ForegroundColor Red; $script:failures++ }
function Write-Info([string]$msg) { Write-Host "        $msg" -ForegroundColor Gray }

function RunSQLText([string]$sql) {
    $tmp = [System.IO.Path]::GetTempFileName()
    [System.IO.File]::WriteAllText($tmp, $sql, [System.Text.Encoding]::UTF8)
    $out = Get-Content $tmp -Raw -Encoding UTF8 | docker exec -i $CONTAINER psql -U $PG_USER -d $DB_NAME -tA 2>&1
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
    return ("$out").Trim()
}

function RunSQLFile([string]$sqlFile) {
    return (Get-Content $sqlFile -Raw -Encoding UTF8 | docker exec -i $CONTAINER psql -U $PG_USER -d $DB_NAME 2>&1)
}

function Set-TempEnv {
    $content = "DATABASE_URL=$DATABASE_URL`nDIRECT_URL=$DATABASE_URL`n"
    [System.IO.File]::WriteAllText($envPath, $content, [System.Text.Encoding]::UTF8)
}

function Restore-Env {
    if ($envExistedBefore) {
        [System.IO.File]::WriteAllText($envPath, $originalEnvContent, [System.Text.Encoding]::UTF8)
        Write-Info "Restored original .env"
    } else {
        Remove-Item $envPath -Force -ErrorAction SilentlyContinue
        Write-Info "Removed temporary .env"
    }
}

function Run-Prisma([string]$args_) {
    # Run prisma from the main repo directory with temp .env in place
    Set-TempEnv
    $out = cmd /c "cd /d `"$MAIN_REPO`" && npx prisma $args_ 2>&1"
    $exitCode = $LASTEXITCODE
    Restore-Env
    return @{ Out = $out; Exit = $exitCode }
}

function Abort([string]$msg) {
    Write-Host "  ABORT  $msg" -ForegroundColor Red
    Restore-Env
    docker rm -f $CONTAINER 2>&1 | Out-Null
    exit 1
}

$failures = 0

# ---- 0. Cleanup ---------------------------------------------------------------
Write-Step "0. Pre-flight cleanup"
$existing = docker ps -a --filter "name=^/${CONTAINER}$" --format "{{.Names}}" 2>&1
if ("$existing" -match $CONTAINER) { docker rm -f $CONTAINER 2>&1 | Out-Null }
Write-Pass "Clean"

# ---- 1. Start container -------------------------------------------------------
Write-Step "1. Start PostgreSQL 14 container on port $PORT"
docker run -d --name $CONTAINER -e POSTGRES_USER=$PG_USER -e POSTGRES_PASSWORD=$PG_PASSWORD -e POSTGRES_DB=$DB_NAME -p "${PORT}:5432" postgres:14-alpine 2>&1 | Out-Null
$ready = $false
for ($i = 1; $i -le 30; $i++) {
    Start-Sleep 1
    if ((docker exec $CONTAINER pg_isready -U $PG_USER -d $DB_NAME 2>&1) -match "accepting") { $ready = $true; Write-Pass "Ready after ${i}s"; break }
    Write-Info "Waiting... ($i/30)"
}
if (-not $ready) { Abort "DB not ready" }
Start-Sleep -Seconds 2

# ---- 2. Customer stub ---------------------------------------------------------
Write-Step "2. Customer stub for unguarded January migration"
$stubSQL = @'
CREATE TABLE "Customer" (
    "id" TEXT NOT NULL, "email" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE', "preferredProviderId" TEXT,
    CONSTRAINT "Customer_pkey" PRIMARY KEY ("id")
);
'@
$r = RunSQLText $stubSQL
Write-Info "$r"
if ("$r" -match "ERROR") { Abort "Stub failed: $r" }
Write-Pass "Stub created"

# ---- 3. Apply January migration SQL + resolve ---------------------------------
Write-Step "3. Apply January migration SQL + resolve externally"
$janPath = Join-Path $MAIN_REPO "prisma\migrations\20260115000001_add_customer_soft_delete\migration.sql"
$r = RunSQLFile $janPath
Write-Info "$r"
if ("$r" -match "ERROR") { Abort "January migration SQL failed" }
Write-Pass "January migration SQL applied"

$res = Run-Prisma "migrate resolve --applied 20260115000001_add_customer_soft_delete"
$res.Out | ForEach-Object { Write-Info "$_" }
if ($res.Exit -ne 0) { Abort "migrate resolve failed (exit $($res.Exit))" }
Write-Pass "January migration resolved in _prisma_migrations"

# ---- 4. Drop stub, deploy main 62-migration chain ----------------------------
Write-Step "4. Drop stub, deploy main 62-migration chain (Stage 6 included)"
$r = RunSQLText 'DROP TABLE "Customer";'
Write-Info "$r"
if ("$r" -match "ERROR") { Abort "Stub drop failed: $r" }
Write-Pass "Stub dropped"

$res = Run-Prisma "migrate deploy"
$res.Out | ForEach-Object { Write-Info "$_" }
if ($res.Exit -ne 0) { Abort "Main migrate deploy failed (exit $($res.Exit))" }
Write-Pass "Main 62-migration chain applied"

# ---- 5. Verify Stage 6 applied -----------------------------------------------
Write-Step "5. Verify all three Stage 6 migrations are recorded as applied"
$s6count = RunSQLText @"
SELECT COUNT(*) FROM _prisma_migrations
WHERE migration_name IN (
  '20261221000000_stage6_provider_min_advance_hours',
  '20261221000001_stage6_provider_businessid_index',
  '20261221000002_stage6_customer_state_reconcile'
) AND finished_at IS NOT NULL
"@
if ("$s6count" -eq "3") {
    Write-Pass "Stage 6: all 3 migrations confirmed applied"
} else {
    Abort "Stage 6 not fully applied (count=$s6count) - this is not the Scenario B state"
}

$totalBefore = RunSQLText "SELECT COUNT(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL"
Write-Info "Total applied before lifecycle introduction: $totalBefore"

# ---- 6. Introduce lifecycle migration as pending ------------------------------
Write-Step "6. Introduce booking_lifecycle_proofs as pending migration"
$srcMig  = Join-Path $AI_REPO "prisma\migrations\20261217000000_booking_lifecycle_proofs\migration.sql"
$destDir = Join-Path $MAIN_REPO "prisma\migrations\20261217000000_booking_lifecycle_proofs"
$destSQL = Join-Path $destDir "migration.sql"
$wasPresent = Test-Path $destDir

if (-not $wasPresent) {
    New-Item -ItemType Directory -Path $destDir -Force | Out-Null
    Copy-Item $srcMig $destSQL -Force
    Write-Info "Copied lifecycle migration into main chain temporarily"
} else {
    Write-Info "Lifecycle migration already in main chain"
}

# Confirm Prisma sees it as pending
$res = Run-Prisma "migrate status"
$statusText = $res.Out -join " "
Write-Info "migrate status exit: $($res.Exit)"
$pendingLine = $res.Out | Where-Object { $_ -match "booking_lifecycle_proofs" }
if ($pendingLine) {
    Write-Pass "Prisma sees booking_lifecycle_proofs as pending"
    $pendingLine | ForEach-Object { Write-Info $_ }
} else {
    if (-not $wasPresent) { Remove-Item $destDir -Recurse -Force -ErrorAction SilentlyContinue }
    Write-Info "Full status output:"
    $res.Out | Select-Object -Last 15 | ForEach-Object { Write-Info $_ }
    Abort "Prisma did not detect lifecycle migration as pending"
}

# Confirm Stage 6 is NOT listed as pending
$s6pattern = "20261221000000|20261221000001|20261221000002"
if ($statusText -match $s6pattern) {
    if (-not $wasPresent) { Remove-Item $destDir -Recurse -Force -ErrorAction SilentlyContinue }
    Abort "Stage 6 migrations appear as pending - unexpected state"
}
Write-Pass "Stage 6 migrations correctly NOT listed as pending"

# ---- 7. Deploy with lifecycle pending ----------------------------------------
Write-Step "7. Run migrate deploy - lifecycle pending, Stage 6 already applied"
$res = Run-Prisma "migrate deploy"
$deployText = $res.Out -join " "
$res.Out | ForEach-Object { Write-Info "$_" }

# Always clean up the temp migration dir
if (-not $wasPresent) {
    Remove-Item $destDir -Recurse -Force -ErrorAction SilentlyContinue
    Write-Info "Removed temporary lifecycle migration dir from main chain"
}

if ($res.Exit -ne 0) { Abort "migrate deploy failed (exit $($res.Exit))" }
Write-Pass "migrate deploy succeeded (exit 0)"

# Stage 6 must NOT have been re-applied
$s6reapplied = "Applying migration.*20261221000000"
if ($deployText -match $s6reapplied) {
    Write-Fail "Stage 6 was re-applied - ordering failure"
} else {
    Write-Pass "Stage 6 was NOT re-applied (correctly skipped)"
}

# Lifecycle migration MUST have been applied
if ($deployText -match "Applying migration.*booking_lifecycle_proofs") {
    Write-Pass "booking_lifecycle_proofs was applied as the pending migration"
} else {
    Write-Fail "booking_lifecycle_proofs was not applied"
}

# ---- 8. Structural verification ----------------------------------------------
Write-Step "8. Structural verification after Scenario B deploy"

$blp = RunSQLText "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='public' AND table_name='BookingLifecycleProof'"
if ("$blp" -eq "1") { Write-Pass "BookingLifecycleProof table exists" }
else { Write-Fail "BookingLifecycleProof table absent" }

$tidx = RunSQLText "SELECT COUNT(*) FROM pg_indexes WHERE schemaname='public' AND indexname='BookingLifecycleProof_tokenHash_key'"
if ("$tidx" -eq "1") { Write-Pass "tokenHash unique index exists" }
else { Write-Fail "tokenHash unique index missing" }

$fkCount = RunSQLText "SELECT COUNT(*) FROM information_schema.table_constraints WHERE constraint_type='FOREIGN KEY' AND table_name='BookingLifecycleProof' AND table_schema='public'"
if ([int]"$fkCount" -eq 2) { Write-Pass "Both foreign keys on BookingLifecycleProof exist" }
else { Write-Fail "Expected 2 FKs, got $fkCount" }

$provDefault = RunSQLText "SELECT column_default FROM information_schema.columns WHERE table_schema='public' AND table_name='Provider' AND column_name='minAdvanceHours'"
if ("$provDefault" -match "^2$") { Write-Pass "Provider.minAdvanceHours default = 2 (Stage 6 intact)" }
else { Write-Fail "Provider.minAdvanceHours default corrupted: $provDefault" }

$bizIdx = RunSQLText "SELECT COUNT(*) FROM pg_indexes WHERE schemaname='public' AND indexname='Provider_businessId_idx'"
if ("$bizIdx" -eq "1") { Write-Pass "Provider_businessId_idx exists (Stage 6 intact)" }
else { Write-Fail "Provider_businessId_idx missing" }

$totalAfter = RunSQLText "SELECT COUNT(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL"
Write-Info "Total applied after lifecycle introduction: $totalAfter"
if ([int]"$totalAfter" -eq ([int]"$totalBefore" + 1)) {
    Write-Pass "Exactly 1 new migration applied (total $totalAfter)"
} else {
    Write-Fail "Expected $([int]$totalBefore + 1) applied, got $totalAfter"
}

# ---- 9. Teardown --------------------------------------------------------------
Write-Step "9. Teardown"
docker rm -f $CONTAINER 2>&1 | Out-Null
Write-Pass "Container removed"

Write-Host ""
if ($failures -eq 0) {
    Write-Host "SCENARIO B: ALL CHECKS PASSED" -ForegroundColor Green
    exit 0
} else {
    Write-Host "SCENARIO B: $failures CHECK(S) FAILED" -ForegroundColor Red
    exit 1
}
