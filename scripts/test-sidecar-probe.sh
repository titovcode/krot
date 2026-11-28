#!/bin/sh
# Regression tests for the Xray sidecar end-to-end health probe.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
SOURCE=${PODKOP_SOURCE:-$ROOT/krot/files/usr/bin/podkop}
TMP=$(mktemp -d "${TMPDIR:-/tmp}/krot-sidecar-probe.XXXXXX")
trap 'rm -rf "$TMP"' EXIT HUP INT TERM

sed -n '/^sidecar_rule_probe() {/,/^}/p' "$SOURCE" > "$TMP/probe.sh"
grep -q '^sidecar_rule_probe() {' "$TMP/probe.sh"
. "$TMP/probe.sh"

fail() {
    printf 'FAIL: %s\n' "$1" >&2
    exit 1
}

CURL_LOG="$TMP/curl.log"
export CURL_LOG
: > "$CURL_LOG"

cat > "$TMP/curl" <<'EOF'
#!/bin/sh
url=
for arg in "$@"; do
    case "$arg" in
    http://* | https://*) url=$arg ;;
    esac
done
printf '%s\n' "$url" >> "$CURL_LOG"

case "${CURL_MODE:-}" in
primary-ok)
    code=204
    ;;
fallback-ok)
    case "$url" in
    *gstatic.com*) code=000 ;;
    *cloudflare.com*) code=204 ;;
    *) code=000 ;;
    esac
    ;;
invalid-primary)
    case "$url" in
    *gstatic.com*) code=invalid ;;
    *cloudflare.com*) code=200 ;;
    *) code=000 ;;
    esac
    ;;
*)
    code=000
    ;;
esac

printf '%s' "$code"
[ "$code" != "000" ]
EOF
chmod +x "$TMP/curl"
PATH="$TMP:$PATH"
export PATH

assert_probe_ok() {
    if ! sidecar_rule_probe 10808; then
        fail "$1"
    fi
}

CURL_MODE=primary-ok
export CURL_MODE
assert_probe_ok "a primary endpoint answer must prove the tunnel is alive"
[ "$(wc -l < "$CURL_LOG" | tr -d ' ')" = "1" ] || fail "a successful primary probe must short-circuit the fallback"
printf 'PASS: primary health endpoint short-circuits the fallback\n'

: > "$CURL_LOG"
CURL_MODE=fallback-ok
export CURL_MODE
assert_probe_ok "a failed primary endpoint must not hide a healthy fallback"
[ "$(wc -l < "$CURL_LOG" | tr -d ' ')" = "2" ] || fail "the fallback endpoint was not tried"
printf 'PASS: fallback health endpoint keeps a working tunnel alive\n'

: > "$CURL_LOG"
CURL_MODE=invalid-primary
export CURL_MODE
assert_probe_ok "an invalid primary response must not hide a healthy fallback"
printf 'PASS: invalid primary response falls back cleanly\n'

: > "$CURL_LOG"
CURL_MODE=all-fail
export CURL_MODE
if sidecar_rule_probe 10808; then
    fail "two failed endpoints must report a dead tunnel"
fi
[ "$(wc -l < "$CURL_LOG" | tr -d ' ')" = "2" ] || fail "both independent endpoints must be checked"
printf 'PASS: two failed endpoints report a real probe failure\n'

printf 'All sidecar health probe tests passed.\n'
