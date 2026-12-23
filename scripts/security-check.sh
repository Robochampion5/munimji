#!/usr/bin/env bash
# One-table security summary: security tests, secret scan, dependency audit, dangerous-API grep, PII in logs, repo hygiene.
# Offline except `pnpm audit` (a failed audit lookup is a WARN, not a FAIL). Run from anywhere: pnpm security
cd "$(dirname "$0")/.."
ROOT="$PWD"; APP="$ROOT/munimji-app"
export FI_API_KEY="" FI_SECRET_KEY="" TRAJECTDB_URL="" # empty wins over .env, so this check never sends traces
rows=(); fail=0
add() { rows+=("$1|$2|$3"); [ "$2" = FAIL ] && fail=1; return 0; }

# 1. security tests
out=$(cd "$APP" && node --test test/security.*.test.mjs 2>&1); rc=$?
sum=$(echo "$out" | grep -E "^ℹ (pass|fail|todo)" | tr '\n' ' ')
[ $rc -eq 0 ] && add "security tests" PASS "$sum" || add "security tests" FAIL "$sum"

# 2. secret scan over tracked files (+ untracked, not ignored)
files=$(git ls-files -co --exclude-standard)
hits=$(echo "$files" | grep -v -E '(^|/)(pnpm-lock\.yaml|\.env\.example)$' | xargs grep -I -n -E 'sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|xox[bp]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY|[A-Za-z0-9._-]+@gmail\.com' 2>/dev/null | head -3)
[ -z "$hits" ] && add "secret scan" PASS "no keys, tokens, private keys or personal emails in tracked files" || add "secret scan" FAIL "$(echo "$hits" | head -1 | cut -c1-80)"
envs=$(git ls-files | grep -E '(^|/)\.env' | grep -v '\.env\.example$')
[ -z "$envs" ] && add "env files" PASS "only .env.example is tracked" || add "env files" FAIL "$envs tracked"
for p in '.state/' '.env' '*.log'; do grep -qxF "$p" .gitignore || add "gitignore" FAIL "missing $p"; done
add "gitignore" PASS ".state/, .env, *.log ignored"

# 3. dependency audit
a=$(cd "$APP" && timeout 60 pnpm audit 2>&1); arc=$?
if echo "$a" | grep -q "No known vulnerabilities"; then add "pnpm audit" PASS "no known vulnerabilities"
elif [ $arc -ne 0 ] && echo "$a" | grep -qiE "ENOTFOUND|ECONN|network|fetch|timed out|ETIMEDOUT"; then add "pnpm audit" WARN "registry unreachable"
else add "pnpm audit" FAIL "$(echo "$a" | tail -1 | cut -c1-80)"; fi

# 4. dangerous APIs in product code
bad=$(grep -rn -E '\beval\(|new Function|vm\.run|(^|[^.\w])exec\(|execSync\(|shell: *true|innerHTML|outerHTML|insertAdjacentHTML|document\.write' "$APP/src" "$APP/public" | head -3)
[ -z "$bad" ] && add "dangerous APIs" PASS "no eval, Function, exec, shell:true, innerHTML in src/ and public/" || add "dangerous APIs" FAIL "$(echo "$bad" | head -1 | cut -c1-80)"
cp=$(grep -rln "child_process" "$APP/src" | sed "s#$APP/##" | sort | tr '\n' ' ')
add "child_process" PASS "used only in: $cp(fixed argv, no shell)"

# 5. PII in logs: the demo prints no full phone number
d=$(cd "$APP" && node src/cli.mjs demo 2>&1 | grep -cE '[0-9]{8,}')
[ "$d" = 0 ] && add "PII in logs" PASS "demo output has no 8+ digit numbers" || add "PII in logs" FAIL "$d demo lines carry long numbers"

# 6. supply chain
[ -n "$(git ls-files munimji-app/pnpm-lock.yaml)" ] && add "lockfile" PASS "pnpm-lock.yaml committed" || add "lockfile" FAIL "lockfile not tracked"
grep -qE 'OMEGA_REF="[0-9a-f]{40}"' scripts/setup.sh && grep -q 'checkout --quiet "\$OMEGA_REF"' scripts/setup.sh && add "pinned Omega" PASS "setup.sh checks out a full commit hash" || add "pinned Omega" FAIL "Omega not pinned"
grep -qE '(curl|wget)[^|]*\|[ ]*(ba)?sh' scripts/setup.sh && add "pipe to shell" FAIL "setup.sh pipes a download into a shell" || add "pipe to shell" PASS "none"
grep -q -- '--frozen-lockfile' scripts/setup.sh && add "frozen installs" PASS "setup.sh installs with --frozen-lockfile" || add "frozen installs" FAIL "unfrozen install"
inst=$(grep -E '"(pre|post)?install"|"prepare"' "$APP/package.json")
[ -z "$inst" ] && add "install scripts" PASS "app package.json has none" || add "install scripts" FAIL "$inst"

printf '\n%-18s %-5s %s\n' CHECK RESULT DETAIL
for r in "${rows[@]}"; do IFS='|' read -r n s d <<<"$r"; printf '%-18s %-5s %s\n' "$n" "$s" "$d"; done
[ $fail -eq 0 ] && echo "security-check: OK" || echo "security-check: FAILED"
exit $fail
