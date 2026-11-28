#!/bin/sh
# Regression tests for the offline Hub catalog path used by show_config.
#
# The export command runs on the LuCI page's critical path. It used to resolve
# the Hub catalog synchronously (5s on a cold cache), which pushed the RPC past
# the browser's patience and left the page stuck at "Loading view...".
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d "${TMPDIR:-/tmp}/krot-hub-offline.XXXXXX")
trap 'rm -rf "$TMP"' EXIT HUP INT TERM

# Pull the cache helpers out of the real updater so the test exercises the
# shipped implementation instead of a copy.
{
    sed -n '/^hub_cache_write() {/,/^}/p' "$ROOT/krot/files/usr/lib/updater.sh"
    sed -n '/^hub_cache_persist_write() {/,/^}/p' "$ROOT/krot/files/usr/lib/updater.sh"
    sed -n '/^hub_cache_seed_offline() {/,/^}/p' "$ROOT/krot/files/usr/lib/updater.sh"
    sed -n '/^_hub_module_config_options() {/,/^}/p' "$ROOT/krot/files/usr/lib/updater.sh"
    sed -n '/^_hub_module_action_outbounds() {/,/^}/p' "$ROOT/krot/files/usr/lib/updater.sh"
} > "$TMP/functions.sh"

for function_name in hub_cache_write hub_cache_persist_write \
    hub_cache_seed_offline _hub_module_config_options _hub_module_action_outbounds; do
    grep -q "^$function_name() {" "$TMP/functions.sh" || {
        printf 'FAIL: could not extract %s\n' "$function_name" >&2
        exit 1
    }
done

. "$TMP/functions.sh"

fail() {
    printf 'FAIL: %s\n' "$1" >&2
    exit 1
}

# --- fixtures ---------------------------------------------------------------
export TMP
HUB_CACHE_FILE="$TMP/hub-modules.json"
HUB_CACHE_PERSIST_FILE="$TMP/persist/hub-modules.json"
NETWORK_CALLS="$TMP/network-calls"
: > "$NETWORK_CALLS"

# Any attempt to reach the Hub counts as a failure for the offline path.
hub_refresh_modules_cache() { printf 'refresh\n' >> "$NETWORK_CALLS"; }
hub_get_modules() { printf 'get_modules\n' >> "$NETWORK_CALLS"; }
updates_init_tmp_dir() { return 0; }
updates_command_exists() { return 0; }
hub_modules_ucode_script() { printf '%s\n' "$TMP/helper.uc"; }
json_utils_ucode() { return 0; }

cat > "$TMP/helper.ucode" <<'EOF'
#!/usr/bin/env ucode
print("module_option\txray\ttest_option\t/etc/xray/conf.d/test.json\txray\t/etc/xray/conf.d\tjson\ttrue\n")
EOF

LISTING='[{"id":"xray","component":"xray","installed":true,"version":"26.11.9"}]'

# --- 1. persistence ---------------------------------------------------------
hub_cache_write "$LISTING"
[ -s "$HUB_CACHE_PERSIST_FILE" ] || fail "persistent listing was not written"
[ "$(cat "$HUB_CACHE_PERSIST_FILE")" = "$LISTING" ] || fail "persistent listing content differs"

# An empty listing must never be persisted: caching a failed fetch would hide
# every module until the entry expires.
rm -f "$HUB_CACHE_PERSIST_FILE"
hub_cache_write "[]"
[ ! -e "$HUB_CACHE_PERSIST_FILE" ] || fail "empty listing was persisted"

# --- 2. offline seed avoids the network ------------------------------------
rm -f "$HUB_CACHE_FILE"
hub_cache_write "$LISTING" > /dev/null
rm -f "$HUB_CACHE_FILE"   # simulate a reboot that cleared /tmp
: > "$NETWORK_CALLS"
HUB_OFFLINE=1
export HUB_OFFLINE
_hub_module_config_options > /dev/null
grep -q . "$NETWORK_CALLS" && fail "offline config options reached the network"
[ -s "$HUB_CACHE_FILE" ] || fail "offline seed did not restore the in-memory cache"
[ "$(cat "$HUB_CACHE_FILE")" = "$LISTING" ] || fail "seeded cache content differs"
printf 'PASS: offline seeding answers from the persisted listing\n'

# --- 3. offline with no persisted listing stays silent ---------------------
rm -f "$HUB_CACHE_FILE" "$HUB_CACHE_PERSIST_FILE"
: > "$NETWORK_CALLS"
_hub_module_action_outbounds > /dev/null
grep -q . "$NETWORK_CALLS" && fail "offline action outbounds reached the network"
[ ! -s "$HUB_CACHE_FILE" ] || fail "offline path invented a cache entry"
printf 'PASS: offline path never waits for the network without a persisted listing\n'

# --- 4. online path still refreshes ---------------------------------------
HUB_OFFLINE=0
export HUB_OFFLINE
rm -f "$HUB_CACHE_FILE"
: > "$NETWORK_CALLS"
_hub_module_config_options > /dev/null
grep -q '^refresh$' "$NETWORK_CALLS" ||
    fail "online path no longer refreshes a cold cache"
printf 'PASS: online path still refreshes the catalog\n'

# --- 5. masking never depends on the catalog ------------------------------
# A module-declared rule config is a complete JSON document with credentials.
# Masking it must not require a Hub listing, otherwise an unavailable catalog
# would export secrets in clear text.
export TMPD="$TMP"
cat > "$TMP/config" <<'CONF'
config xray 'xray'
	option xray_json '{"inbounds":[{"tag":"secret-inbound","port":10808}]}'
	option ordinary 'visible'

config section 'main'
	option source_ip_cidr '10.0.0.0/8'
CONF
awk '/^show_config\(\) \{/{emit=1} emit{print} emit && /^\}/{exit}' \
    "$ROOT/krot/files/usr/bin/podkop" |
    # This one sed expression uses the GNU `c\` form, which BSD sed on macOS
    # rejects. The router runs busybox sed. Drop only that clause so the test
    # can run on both; the module-JSON masking asserted below is unaffected.
    grep -v "option outbound_json '\\\\''MASKED'\\\\'''" > "$TMP/show_config.sh"
grep -q '^show_config() {' "$TMP/show_config.sh" || fail "could not extract show_config"

cat > "$TMP/mask.sh" <<'MASK'
#!/bin/sh
set -eu
TMPD=$1
PODKOP_CONFIG="$TMPD/config"
nolog() { :; }
log() { :; }
# Simulate an unavailable catalog: the module helper declares nothing.
module_config_option_names() { :; }
. "$TMPD/show_config.sh"
show_config > "$TMPD/exported"
MASK

if ! sh "$TMP/mask.sh" "$TMP"; then
    fail "show_config failed with an unavailable catalog"
fi
grep -q 'secret-inbound' "$TMP/exported" && fail "module JSON config leaked a credential"
grep -q "option xray_json 'MASKED'" "$TMP/exported" ||
    fail "module JSON config was not masked without the catalog"
grep -q "option source_ip_cidr '10.0.0.0/8'" "$TMP/exported" ||
    fail "rule source addresses were masked by mistake"
grep -q "ordinary 'visible'" "$TMP/exported" || fail "ordinary option disappeared"
printf 'PASS: masking survives an unavailable catalog without over-masking\n'

printf 'All Hub offline cache tests passed.\n'
