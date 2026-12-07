#!/usr/bin/env bash
# scripts/test-architecture.sh: proves scripts/check-architecture.sh really fails.
# For each rule it copies src/ to a temp folder, plants ONE violation, and expects the check to fail and to
# name that rule. It also expects the untouched copy to pass, and a missing src/ to fail with exit 2.
set -u
HERE="$(cd "$(dirname "$0")/.." && pwd)"
CHECK="$HERE/scripts/check-architecture.sh"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
bad=0

fresh() { rm -rf "$TMP/r"; mkdir -p "$TMP/r"; cp -r "$HERE/src" "$TMP/r/src"; }
expect_fail() { # <rule fragment> <file in src> <line to append>
  fresh; printf '\n%s\n' "$3" >> "$TMP/r/src/$2"
  out=$(ARCH_ROOT="$TMP/r" bash "$CHECK" 2>&1); rc=$?
  if [ $rc -eq 1 ] && echo "$out" | grep -q "$1"; then echo "ok   fails for: $1"; else echo "FAIL did not catch: $1 (exit $rc)"; echo "$out" | head -3; bad=1; fi
}

fresh; ARCH_ROOT="$TMP/r" bash "$CHECK" >/dev/null 2>&1 && echo "ok   clean copy passes" || { echo "FAIL clean copy does not pass"; bad=1; }
expect_fail "R1" server.ts 'import { Client } from "pg";'
expect_fail "R2" inventory-tools.ts 'const x = "set_config(1)";'
expect_fail "R3b" server.ts 'const id = ns.idFromName(`org:${orgId}`);'
expect_fail "R3 " inventory-tools.ts 'const id = ns.idFromName(tenantObjectName(a));'
expect_fail "R4" inventory-tools.ts 'await env.CACHE.get("k");'
expect_fail "R5 " inventory-tools.ts 'const s = env.BETTER_AUTH_SECRET;'
expect_fail "R5b" inventory-tools.ts 'const s = env.REQUEST_STATE_SECRET;'
expect_fail "R5c" inventory-tools.ts 'const s = env.DATABASE_URL;'
expect_fail "R9" inventory-tools.ts 'const q = "SELECT * FROM stock_movements";'
expect_fail "R6" inventory-tools.ts 'class X extends McpAgent {}'
expect_fail "R7" inventory-tools.ts 'import x from "../../step-03-other/src/a";'
fresh; printf '\n// planted\n' >> "$TMP/r/src/playbook-tools.ts"
# R8: a tool input schema with an orgId field (planted inside an existing tool file)
sed -i '0,/inputSchema: z.object({/s//inputSchema: z.object({\n        orgId: z.string(),/' "$TMP/r/src/playbook-tools.ts"
out=$(ARCH_ROOT="$TMP/r" bash "$CHECK" 2>&1); rc=$?
if [ $rc -eq 1 ] && echo "$out" | grep -q "R8"; then echo "ok   fails for: R8"; else echo "FAIL did not catch: R8 (exit $rc)"; bad=1; fi
rm -rf "$TMP/r"; mkdir "$TMP/r"
ARCH_ROOT="$TMP/r" bash "$CHECK" >/dev/null 2>&1; [ $? -eq 2 ] && echo "ok   a missing src/ is a failure (exit 2), not a pass" || { echo "FAIL missing src/ did not exit 2"; bad=1; }

[ $bad -eq 0 ] && echo "Architecture self-test passed." || { echo "Architecture self-test FAILED." >&2; exit 1; }
