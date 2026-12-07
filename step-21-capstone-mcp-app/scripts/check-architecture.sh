#!/usr/bin/env bash
# scripts/check-architecture.sh: fails when the source crosses a boundary in ARCHITECTURE.md.
#
# WHAT IT CAN CHECK: text searches over src/. Each rule says "this thing may appear only in these files".
# WHAT IT CANNOT CHECK: it does not understand code. A rule is broken in spirit by a helper that hides the
# forbidden thing behind a new name, by code generated at run time, or by a file outside src/. It checks the
# letter of each rule. Reviewing a change still matters.
# It FAILS (exit 1) on a violation, and also (exit 2) if src/ is missing or a search itself breaks, so a
# broken check can never look like a pass.
# ARCH_ROOT (default: the step folder) lets scripts/test-architecture.sh run it on a copy with a planted violation.
set -u
ROOT="${ARCH_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
SRC="$ROOT/src"
[ -d "$SRC" ] || { echo "ARCHITECTURE CHECK BROKEN: $SRC is missing" >&2; exit 2; }
[ -n "$(ls "$SRC"/*.ts 2>/dev/null)" ] || { echo "ARCHITECTURE CHECK BROKEN: no .ts files in $SRC" >&2; exit 2; }

failed=0
broken=0

# forbid <rule-name> <extended-regex> <allowed-file-regex>
# Any line in src/ matching the pattern, in a file NOT matching the allowed list, is a violation.
forbid() {
  local rule="$1" pattern="$2" allowed="$3" out rc
  out=$(grep -rnE --include='*.ts' -e "$pattern" "$SRC" 2>&1); rc=$?
  if [ $rc -gt 1 ]; then echo "ARCHITECTURE CHECK BROKEN: search failed for rule: $rule" >&2; broken=1; return; fi
  [ $rc -eq 1 ] && return
  while IFS= read -r line; do
    [ -z "$line" ] && continue
    file="${line%%:*}"; rel="${file#"$ROOT"/}"
    if ! [[ "$rel" =~ $allowed ]]; then
      echo "VIOLATION [$rule] $rel:${line#*:}" | cut -c1-200
      failed=1
    fi
  done <<< "$out"
}

# R1: only the database module opens a connection (imports the pg driver).
forbid "R1 only src/db.ts imports the pg driver" "from ['\"]pg['\"]" '^src/db\.ts$'
# R2: only the database module sets the tenant for row-level security.
forbid "R2 only src/db.ts calls set_config or names app.tenant_id" "set_config|app\.tenant_id" '^src/db\.ts$'
# R3: Durable Object names are built by the tenant helper.
forbid "R3 idFromName must be given tenantObjectName(...)" "idFromName\(" '^src/user-state\.ts$'
forbid "R3b idFromName/getByName without the tenant helper" "idFromName\((\`|['\"])|getByName\(" '^$'
# R4: only the tenant module and the settings module touch the KV cache.
forbid "R4 only src/tenant.ts and src/settings.ts use the CACHE namespace" "\.CACHE\b|env\.CACHE" '^src/(tenant|settings)\.ts$'
# R5: secrets are read only where they are used.
forbid "R5 BETTER_AUTH_SECRET only in auth.ts and auth-options.ts" "BETTER_AUTH_SECRET" '^src/(auth|auth-options)\.ts$'
forbid "R5b REQUEST_STATE_SECRET only in confirm.ts" "REQUEST_STATE_SECRET" '^src/confirm\.ts$'
forbid "R5c no connection string in src" "DATABASE_URL|connectionString *[:=] *['\"]postgres" '^src/db\.ts$'
# R9: the inventory tables are named in SQL only in the inventory module, so every stock change and purchase order
# goes through functions that check stock, status and role in one place, and no tool file can run its own query.
forbid "R9 inventory tables only in src/inventory.ts" "(FROM|JOIN|INTO|UPDATE) +(products|suppliers|stock_movements|purchase_orders|po_lines)\\b" '^src/inventory\.ts$'
# R6: forbidden APIs of the old design.
forbid "R6 no McpAgent, no SDK v1" "McpAgent|@modelcontextprotocol/sdk" '^$'
# R7: no step imports code from another step folder.
forbid "R7 no imports across step folders" "from ['\"](\.\./){2,}|step-[0-9]{2}-[a-z-]+/" '^$'

# R8: no tool takes a company or user ID as input. Looks inside every inputSchema block of the files that register tools.
files=$(grep -rlE --include='*.ts' "registerTool|registerAppTool" "$SRC" 2>&1); rc=$?
if [ $rc -gt 1 ]; then echo "ARCHITECTURE CHECK BROKEN: search failed for rule R8" >&2; broken=1; elif [ $rc -eq 0 ]; then
  for f in $files; do
    hit=$(awk '/inputSchema/ {on=1} /outputSchema|annotations|async \(/ {on=0} on && /(orgId|org_id|userId|user_id|tenant)[ ]*:[ ]*z\./ {print FILENAME":"FNR": "$0}' "$f")
    if [ -n "$hit" ]; then echo "VIOLATION [R8 a tool input schema has a company or user field] ${hit#"$ROOT"/}" | cut -c1-200; failed=1; fi
  done
fi

[ $broken -ne 0 ] && exit 2
if [ $failed -ne 0 ]; then echo "Architecture check FAILED. See ARCHITECTURE.md; change the code, or ask the owner to change the rule (never both in one commit)." >&2; exit 1; fi
echo "Architecture check passed (9 rules)."
