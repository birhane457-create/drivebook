# Migration correction test: verify both DO-block paths of the lifecycle-proof migration.
# Path A: table absent  -> table created correctly.
# Path B: table present -> validation passes without error.
# Path C: table present, missing index -> validation raises EXCEPTION.

$CONTAINER   = "drivebook-mig-correction"
$PORT        = 5449
$PG_USER     = "postgres"
$PG_PASSWORD = "dbpassword"
$DB_NAME     = "drivebook_mig_test"
$MIG_FILE    = "e:\DOC\flowstate-wms\drivebook-ai-integration\prisma\migrations\20261217000000_booking_lifecycle_proofs\migration.sql"

$failures = 0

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
    return (Get-Content -LiteralPath $sqlFile -Raw -Encoding UTF8 |
        docker exec -i $CONTAINER psql -U $PG_USER -d $DB_NAME 2>&1)
}

function Abort([string]$msg) {
    Write-Host "  ABORT  $msg" -ForegroundColor Red
    docker rm -f $CONTAINER 2>&1 | Out-Null
    exit 1
}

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
Start-Sleep 2

# ---- 2. Create prerequisite tables (User and Booking FKs required) -----------
Write-Step "2. Create prerequisite tables"
$prereq = @'
CREATE TABLE "User" ("id" TEXT NOT NULL, "email" TEXT NOT NULL UNIQUE, CONSTRAINT "User_pkey" PRIMARY KEY ("id"));
CREATE TABLE "Booking" ("id" TEXT NOT NULL, CONSTRAINT "Booking_pkey" PRIMARY KEY ("id"));
'@
$r = RunSQLText $prereq
Write-Info "$r"
if ("$r" -match "ERROR") { Abort "Prerequisite tables failed: $r" }
Write-Pass "User and Booking tables created"

# ---- 3. PATH A: first application (table absent) ----------------------------
Write-Step "3. Path A: first application (BookingLifecycleProof absent)"
$r = RunSQLFile $MIG_FILE
Write-Info "$r"
if ("$r" -match "ERROR") { Abort "Path A failed: $r" }
if ("$r" -notmatch "BookingLifecycleProof: table created") { Abort "Path A: expected NOTICE not found" }
Write-Pass "Path A: migration applied, NOTICE emitted"

# Verify table structure
$cols = RunSQLText "SELECT string_agg(column_name,',' ORDER BY column_name) FROM information_schema.columns WHERE table_schema='public' AND table_name='BookingLifecycleProof'"
# information_schema returns column names as stored (mixed case for quoted identifiers)
# Split and check with case-sensitive comparison
$actualCols = $cols -split ',' | ForEach-Object { $_.Trim() } | Sort-Object
$expected = @("action","bookingId","consumedAt","createdAt","customerUserId","expiresAt","id","tokenHash") | Sort-Object
$missing = $expected | Where-Object { $actualCols -cnotcontains $_ }
if ($missing.Count -eq 0) { Write-Pass "All 8 columns present" }
else {
    Write-Info "Actual cols: $cols"
    Write-Fail "Missing columns: $($missing -join ', ')"
}

$tidx = RunSQLText "SELECT COUNT(*) FROM pg_indexes WHERE schemaname='public' AND indexname='BookingLifecycleProof_tokenHash_key'"
if ("$tidx" -eq "1") { Write-Pass "tokenHash unique index exists" } else { Write-Fail "tokenHash unique index missing" }

$eidx = RunSQLText "SELECT COUNT(*) FROM pg_indexes WHERE schemaname='public' AND indexname='BookingLifecycleProof_expiresAt_idx'"
if ("$eidx" -eq "1") { Write-Pass "expiresAt index exists" } else { Write-Fail "expiresAt index missing" }

$fkCount = RunSQLText "SELECT COUNT(*) FROM information_schema.table_constraints WHERE constraint_type='FOREIGN KEY' AND table_name='BookingLifecycleProof' AND table_schema='public'"
if ([int]"$fkCount" -eq 2) { Write-Pass "Both foreign keys exist" } else { Write-Fail "Expected 2 FKs, got $fkCount" }

$check = RunSQLText "SELECT COUNT(*) FROM information_schema.check_constraints WHERE constraint_schema='public' AND constraint_name='BookingLifecycleProof_action_check'"
if ("$check" -eq "1") { Write-Pass "action CHECK constraint exists" } else { Write-Fail "action CHECK constraint missing" }

# ---- 4. PATH B: repeat application (table present, structure correct) --------
Write-Step "4. Path B: repeat application (table present and correct)"
$r = RunSQLFile $MIG_FILE
Write-Info "$r"
if ("$r" -match "ERROR") {
    Write-Fail "Path B failed with ERROR: $r"
} else {
    if ("$r" -match "validated successfully") { Write-Pass "Path B: validation passed, no error" }
    else { Write-Fail "Path B: expected NOTICE 'validated successfully' not found in: $r" }
}

# ---- 5. PATH C: repeat application with missing index (should RAISE EXCEPTION) ----
Write-Step "5. Path C: validation detects missing index (should raise EXCEPTION)"
$dropIdx = RunSQLText 'DROP INDEX IF EXISTS "BookingLifecycleProof_expiresAt_idx";'
Write-Info "Drop expiresAt index: $dropIdx"
$r = RunSQLFile $MIG_FILE
Write-Info "$r"
if ("$r" -match "ERROR.*BookingLifecycleProof exists but is missing index BookingLifecycleProof_expiresAt_idx") {
    Write-Pass "Path C: EXCEPTION raised correctly for missing index"
} elseif ("$r" -match "ERROR") {
    Write-Pass "Path C: some ERROR raised (migration correctly rejected) -- $r"
} else {
    Write-Fail "Path C: expected EXCEPTION for missing index, got: $r"
}

# ---- 6. Teardown ---------------------------------------------------------------
Write-Step "6. Teardown"
docker rm -f $CONTAINER 2>&1 | Out-Null
Write-Pass "Container removed"

Write-Host ""
if ($failures -eq 0) {
    Write-Host "MIGRATION CORRECTION TEST: ALL CHECKS PASSED" -ForegroundColor Green
    exit 0
} else {
    Write-Host "MIGRATION CORRECTION TEST: $failures CHECK(S) FAILED" -ForegroundColor Red
    exit 1
}
