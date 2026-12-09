#!/bin/bash
# Black-box tests: the CLI runs against fake asc, git, xcodebuild, xcodegen, curl and
# sentry-cli that log their arguments. No network, no credentials.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
PROJECT=$(cd "$HERE/.." && pwd)
CLI="$PROJECT/dist/cli.js"
[ -f "$CLI" ] || { echo "build first: npm run build" >&2; exit 1; }
mkdir -p "$PROJECT/tmp"
TEST_ROOT=$(mktemp -d "$PROJECT/tmp/release-tests.XXXXXX")
trap 'rm -rf "$TEST_ROOT"' EXIT
export CLI TEST_ROOT
export PATH="$TEST_ROOT/bin:$PATH"
export LOG="$TEST_ROOT/calls"
export FIXTURE_REVIEW_PASSWORD=fixture-password-9f3a
export FIXTURE_PASSCODE=fixture-passcode-5c1e FIXTURE_TICKET=ticket-secret-77 FIXTURE_SENTRY_TOKEN=fixture-sentry-token-7d2b
export BODY="$TEST_ROOT/body.json"
export SHA=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
export VERSION=1.1
REPO="$TEST_ROOT/demo"
PLAIN="$TEST_ROOT/plain"
mkdir -p "$TEST_ROOT/bin" "$REPO/scripts" "$REPO/ios" "$REPO/store" "$PLAIN/scripts" "$PLAIN/ios/Config" "$PLAIN/store/shots"

# --- the Demo app: every feature on --------------------------------------------------------
cat > "$REPO/asc-ship.config.json" <<'JSON'
{
  "appId": "1234567890",
  "name": "Demo",
  "releaseCommand": ["scripts/release.sh"],
  "ios": {
    "project": "ios/Demo.xcodeproj",
    "scheme": "Demo",
    "exportOptions": "ios/ExportOptions.plist",
    "versionFile": "ios/project.yml",
    "xcodegen": "ios"
  },
  "locales": ["ja", "en-US"],
  "copyright": "2026 Demo",
  "build": {
    "checks": [
      { "file": "ios/project.yml", "pattern": "^\\s*TARGETED_DEVICE_FAMILY: *\"?1\"? *$", "message": "project.yml must target iPhone only (TARGETED_DEVICE_FAMILY \"1\")" }
    ],
    "preArchive": [
      ["env", "IOS_TEST_DERIVED={artifacts}/derived", "{root}/scripts/ios-test.sh", "Unit"],
      ["env", "IOS_TEST_DERIVED={artifacts}/derived", "{root}/scripts/ios-test.sh", "Smoke"]
    ]
  },
  "prepare": {
    "forbiddenText": [
      { "pattern": "通知|notif", "flags": "i", "message": "store text must not mention notifications", "whatsNew": true, "files": ["store/en-US.json"] }
    ],
    "hooks": {
      "beforeCreate": ["{root}/scripts/hook.sh", "before-create", "{version}", "{metadataDir}"],
      "afterCreate": ["{root}/scripts/hook.sh", "after-create", "{version}", "{metadataDir}"],
      "afterApply": ["{root}/scripts/hook.sh", "after-apply", "{version}", "{metadataDir}"]
    },
    "ageRating": { "sharedLocation": false, "datingAndRelationships": false }
  },
  "reviewAccount": { "signInUrl": "https://demo.example.test/api/review-sign-in" },
  "sentry": { "org": "demo-org", "project": "demo-ios" }
}
JSON
printf 'name: Demo\nsettings:\n  base:\n    MARKETING_VERSION: "1.1"\n    TARGETED_DEVICE_FAMILY: "1"\n' > "$REPO/ios/project.yml"
: > "$REPO/ios/ExportOptions.plist"
echo '{"promotionalText": "Track things."}' > "$REPO/store/en-US.json"
cat > "$REPO/scripts/release.sh" <<'WRAPPER'
#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
exec node "$CLI" "$@"
WRAPPER
cat > "$REPO/scripts/ios-test.sh" <<'FAKE'
#!/bin/bash
set -eu
printf 'ios-test %s\n' "$*" >> "$LOG"
case "$1" in Unit) exit "${UNIT_TEST_EXIT:-0}" ;; Smoke) exit "${SMOKE_EXIT:-0}" ;; esac
FAKE
cat > "$REPO/scripts/hook.sh" <<'FAKE'
#!/bin/bash
set -eu
printf 'hook %s cwd=%s app=%s whatsNew=%s\n' "$*" "$PWD" "$ASC_SHIP_APP_ID" "$ASC_SHIP_WHATS_NEW" >> "$LOG"
env | grep ^ASC_SHIP_ > "$ASC_SHIP_METADATA_DIR/hook-env-$1"
[ "${HOOK_FAIL:-}" != "$1" ] || { echo 'hook refused' >&2; exit 3; }
FAKE

# --- a plain app: workspace, xcconfig, no xcodegen/sentry/review account; screenshots -------
cat > "$PLAIN/asc-ship.config.json" <<'JSON'
{
  "appId": "1234567891",
  "name": "Plain",
  "ios": {
    "workspace": "ios/Plain.xcworkspace",
    "scheme": "Plain",
    "productName": "PlainApp",
    "exportOptions": "ios/Config/ExportOptions.plist",
    "versionFile": "ios/Config/Version.xcconfig",
    "buildSettings": ["SENTRY_ENV=production"]
  },
  "locales": ["ja", "en-US"],
  "prepare": {
    "copyFields": [],
    "screenshots": { "deviceType": "IPHONE_67", "locales": { "ja": "store/shots" }, "keepInherited": ["en-US"] }
  }
}
JSON
printf 'MARKETING_VERSION = 1.1\n' > "$PLAIN/ios/Config/Version.xcconfig"
: > "$PLAIN/ios/Config/ExportOptions.plist"
cp "$REPO/scripts/release.sh" "$PLAIN/scripts/release.sh"

cat > "$TEST_ROOT/bin/asc" <<'FAKE'
#!/bin/bash
set -eu
printf 'asc %s\n' "$*" >> "$LOG"
[ "${ASC_TELEMETRY_DISABLED:-}" = 1 ]
case "$*" in
    --version) echo "${CLI_VERSION:-6.5.3} (commit: test, date: test)" ;;
    'builds next-build-number --app '*' --platform IOS') echo '{"nextBuildNumber":42}' ;;
    'versions list --app '*' --platform IOS --version '*)
        if [ "${NO_VERSION:-0}" = 1 ]; then echo '{"data":[]}'
        else printf '{"data":[{"id":"new-version","attributes":{"versionString":"%s","appStoreState":"%s","releaseType":"MANUAL"}}]}\n' "$VERSION" "${TARGET_STATE:-PREPARE_FOR_SUBMISSION}"; fi ;;
    'versions list --app '*' --platform IOS --paginate')
        if [ -n "${EXISTING_VERSION_STATE:-}" ]; then
            printf '{"data":[{"id":"new-version","attributes":{"versionString":"%s","appStoreState":"%s"}},{"id":"old-version","attributes":{"versionString":"1.0"}},{"id":"older","attributes":{"versionString":"0.9"}}]}\n' "$VERSION" "$EXISTING_VERSION_STATE"
        else
            echo '{"data":[{"id":"old-version","attributes":{"versionString":"1.0"}},{"id":"older","attributes":{"versionString":"0.9"}},{"id":"newer","attributes":{"versionString":"2.0"}}]}'
        fi ;;
    'api GET /v1/appStoreVersions/old-version/appStoreReviewDetail')
        python3 - <<'PY'
import json,os
notes='DEMO VIDEO\nKeep before.\n\nWHAT CHANGED IN 1.0\nOld changes.\n\nHOW TO REVIEW\nKeep after.\n'
if os.environ.get('REVIEW_NOTES_FILE'):
    with open(os.environ['REVIEW_NOTES_FILE'], newline='') as f: notes=f.read()
if os.environ.get('BAD_NOTES') == 'missing': notes='No matching section'
if os.environ.get('BAD_NOTES') == 'duplicate': notes += '\nWHAT CHANGED IN 0.9\nDuplicate.\n'
if os.environ.get('NO_SOURCE_DETAIL') == '1': print(json.dumps({'data': None})); raise SystemExit
print(json.dumps({'data':{'id':'old-detail','attributes':{'notes':notes,'contactEmail':'review@example.test','demoAccountRequired':True,'demoAccountName':'demo@example.test','demoAccountPassword':os.environ['FIXTURE_REVIEW_PASSWORD']}}}))
PY
        ;;
    'api GET /v1/appStoreVersions/new-version/appStoreReviewDetail')
        if [ "${EXISTING_DETAIL:-0}" != 1 ]; then echo '{"data":null}'
        elif [ "${NO_DEMO_PASSWORD:-0}" = 1 ]; then echo '{"data":{"id":"new-detail","attributes":{"notes":"WHAT CHANGED IN 1.1\nOld.","demoAccountPassword":""}}}'
        else printf '{"data":{"id":"new-detail","attributes":{"notes":"Intro.\\n\\nWHAT CHANGED IN 1.1\\nOld.\\n\\nOutro.","demoAccountName":"demo@example.test","demoAccountPassword":"%s"}}}\n' "$FIXTURE_PASSCODE"; fi ;;
    'api GET /v1/appStoreVersions/new-version/build')
        if [ "${NO_BUILD:-0}" = 1 ]; then echo '{"data":null}'; else echo '{"data":{"id":"b","attributes":{"version":"42","processingState":"VALID"}}}'; fi ;;
    'api GET /v1/reviewSubmissions --query filter[app]='*' --query filter[platform]=IOS --query include=appStoreVersionForReview --paginate')
        echo '{"data":[{"id":"s1","attributes":{"state":"COMPLETE","submittedDate":"2026-01-01T00:00:00Z"},"relationships":{"appStoreVersionForReview":{"data":{"id":"old-version"}}}},{"id":"s2","attributes":{"state":"WAITING_FOR_REVIEW","submittedDate":"2026-02-01T00:00:00Z"},"relationships":{"appStoreVersionForReview":{"data":{"id":"new-version"}}}}]}' ;;
    'api GET /v1/apps/'*'/appInfos --paginate')
        if [ "${APP_INFO_READ_ONLY:-0}" = 0 ] && { [ -n "${EXISTING_VERSION_STATE:-}" ] || grep -q '^asc versions create ' "$LOG"; }; then
            echo '{"data":[{"id":"live-info","attributes":{"state":"READY_FOR_DISTRIBUTION"}},{"id":"edit-info","attributes":{"appStoreState":"PREPARE_FOR_SUBMISSION"}}]}'
        else
            echo '{"data":[{"id":"live-info","attributes":{"state":"READY_FOR_DISTRIBUTION"}}]}'
        fi ;;
    'api GET /v1/appInfos/edit-info/ageRatingDeclaration')
        if [ "${RATING_SET:-0}" = 1 ]; then v=false; else v=null; fi
        echo "{\"data\":{\"id\":\"edit-rating\",\"attributes\":{\"sharedLocation\":$v,\"datingAndRelationships\":$v}}}" ;;
    'api PATCH /v1/ageRatingDeclarations/edit-rating --confirm --body '*)
        python3 - "$@" <<'PY'
import json, sys
assert json.loads(sys.argv[6]) == {'data': {'type': 'ageRatingDeclarations', 'id': 'edit-rating',
    'attributes': {'sharedLocation': False, 'datingAndRelationships': False}}}
PY
        ;;
    'api POST /v1/appStoreReviewDetails --confirm --body-file -'|'api PATCH /v1/appStoreReviewDetails/new-detail --confirm --body-file -')
        tee "$BODY" ;; # the real API echoes the written attributes back
    'versions create '*)
        python3 - "$@" <<'PY'
import pathlib, sys
args = sys.argv[1:]
version = args[args.index('--version') + 1]
for name in ('ja.json', 'en-US.json'):
    assert pathlib.Path('tmp/release/prepare-' + version, 'version', version, name).is_file()
PY
        ;;
    'versions update --version-id new-version '*) ;;
    'metadata apply '*)
        python3 - "$@" <<'PY'
import pathlib, sys
args = sys.argv[1:]
version = args[args.index('--version') + 1]
assert args[args.index('--include') + 1] == 'localizations'
base = pathlib.Path(args[args.index('--dir') + 1])
assert (base / 'version' / version / 'ja.json').is_file() and (base / 'version' / version / 'en-US.json').is_file()
PY
        ;;
    'screenshots validate --path '*' --device-type IPHONE_67') echo 'validated' ;;
    'screenshots upload '*' --device-type IPHONE_67 --replace --confirm') echo 'uploaded' ;;
    'screenshots list --app 1234567891 --version '*' --locale en-US --platform IOS')
        python3 - "$*" <<'PY'
import json, os, sys
target = f"--version {os.environ['VERSION']} " in sys.argv[1]
mode = os.environ.get("EN_SCREENSHOTS", "")
checksums = ["first", "second"]
if target and mode == "reordered": checksums.reverse()
if target and mode == "changed": checksums[0] = "other"
sets = [{"set": {"attributes": {"screenshotDisplayType": "APP_IPHONE_67"}},
         "screenshots": [{"attributes": {"sourceFileChecksum": c}} for c in checksums]}]
print(json.dumps({"sets": [] if mode == "missing" else sets}))
PY
        ;;
    'publish testflight --app '*' --ipa '*' --upload-only --wait')
        exit "${UPLOAD_EXIT:-0}" ;;
    'builds test-notes update --app '*' --build-number 42 --platform IOS --version '*' --locale ja --whats-new '*)
        exit "${NOTES_EXIT:-0}" ;;
    'builds list --app 1234567890 --platform IOS --version '*' --processing-state all --paginate')
        echo '{"data":[{"id":"b1","attributes":{"version":"41","processingState":"VALID"}},{"id":"b2","attributes":{"version":"42","processingState":"PROCESSING"}}]}' ;;
    'versions attach-build --app '*' --platform IOS --version '*' --build-number 42')
        exit "${ATTACH_EXIT:-0}" ;;
    'validate --app '*' --platform IOS --version '*) exit "${VALIDATE_EXIT:-0}" ;;
    'review submit --app '*' --platform IOS --version '*' --build-number 42 --confirm') ;;
    *) echo "unexpected asc: $*" >&2; exit 1 ;;
esac
FAKE
cat > "$TEST_ROOT/bin/git" <<'FAKE'
#!/bin/bash
set -eu
printf 'git %s\n' "$*" >> "$LOG"
case "$*" in
    'branch --show-current') echo "${BRANCH:-main}" ;;
    'status --porcelain --untracked-files=all') printf '%s' "${DIRTY:-}" ;;
    'rev-parse HEAD') echo "$SHA" ;;
    'rev-parse refs/remotes/origin/main') echo "${ORIGIN_SHA:-$SHA}" ;;
    'show-ref --verify --quiet refs/tags/'*) [ "${EXISTING_TAG:-0}" = 1 ] ;;
    'describe --tags --match ios/v* --abbrev=0 HEAD') if [ "${NO_TAG:-0}" = 1 ]; then exit 1; fi; echo ios/v1.0-40 ;;
    'log '*) echo 'aaaaaaa Candidate change' ;;
    'tag -a '*|'push origin refs/tags/'*|'cat-file -e '*) ;;
    *) echo "unexpected git: $*" >&2; exit 1 ;;
esac
FAKE
cat > "$TEST_ROOT/bin/xcodebuild" <<'FAKE'
#!/bin/bash
set -eu
printf 'xcodebuild %s\n' "$*" >> "$LOG"
while [ "$#" -gt 0 ]; do
    if [ "$1" = -derivedDataPath ]; then mkdir -p "$2"; fi
    if [ "$1" = -exportPath ]; then mkdir -p "$2"; touch "$2/Demo.ipa" "$2/PlainApp.ipa"; fi
    if [ "$1" = -archivePath ]; then mkdir -p "$2/dSYMs"; fi
    shift
done
FAKE
cat > "$TEST_ROOT/bin/xcodegen" <<'FAKE'
#!/bin/bash
printf 'xcodegen %s cwd=%s\n' "$*" "$PWD" >> "$LOG"
FAKE
cat > "$TEST_ROOT/bin/curl" <<'FAKE'
#!/bin/bash
printf 'curl %s\n' "$*" >> "$LOG"
stdin=$(cat)
case "$stdin" in *"\"passcode\": \"$FIXTURE_PASSCODE\""*) ;; *) echo 'curl: wrong body' >&2; exit 2 ;; esac
case "${CURL_MODE:-ok}" in
    ok) printf '{"ticket":"%s"}\n200' "$FIXTURE_TICKET" ;;
    401) printf '{"error":"%s"}\n401' "$FIXTURE_TICKET" ;;
    noticket) printf '{}\n200' ;;
    emptyticket) printf '{"ticket":""}\n200' ;;
    down) exit 7 ;;
esac
FAKE
cat > "$TEST_ROOT/bin/sentry-cli" <<'FAKE'
#!/bin/bash
printf 'sentry-cli %s\n' "$*" >> "$LOG"
case "$1" in
    info)
        DEFAULT_JSON='{"config":{},"auth":{"type":"token","successful":true},"have_dsn":false}'
        printf '%s\n' "${SENTRY_INFO_JSON:-$DEFAULT_JSON}"
        echo "token $FIXTURE_SENTRY_TOKEN" >&2
        exit "${SENTRY_INFO_EXIT:-0}" ;;
    *) exit "${SENTRY_EXIT:-0}" ;;
esac
FAKE
chmod +x "$TEST_ROOT/bin/"* "$REPO/scripts/"* "$PLAIN/scripts/"*
printf 'New fixes.\nSecond line.\n' > "$TEST_ROOT/changes.txt"
printf '  改善しました。\n\n読み込みを改善しました。\n \t\n' > "$TEST_ROOT/whats-new.txt"
printf 'Improved tracking.\n' > "$TEST_ROOT/whats-new-en.txt"
NOTES="$TEST_ROOT/tf-notes.txt"
printf 'テスト版です。\n\n' > "$NOTES"
printf ' \t\n' > "$TEST_ROOT/tf-blank.txt"
python3 -c "print('巻' * 4001)" > "$TEST_ROOT/tf-4001.txt"

count=0
reset_case() {
    rm -rf "$REPO/tmp" "$PLAIN/tmp"
    : > "$LOG"
    rm -f "$BODY"
    unset EXISTING_DETAIL DIRTY BRANCH ORIGIN_SHA EXISTING_TAG CLI_VERSION UPLOAD_EXIT ATTACH_EXIT NOTES_EXIT VALIDATE_EXIT NO_TAG BAD_NOTES \
        REVIEW_NOTES_FILE NO_DEMO_PASSWORD CURL_MODE SENTRY_EXIT SENTRY_INFO_EXIT SENTRY_INFO_JSON SENTRY_CLI EXISTING_VERSION_STATE \
        UNIT_TEST_EXIT SMOKE_EXIT APP_INFO_READ_ONLY HOOK_FAIL RATING_SET EN_SCREENSHOTS NO_VERSION TARGET_STATE NO_BUILD NO_SOURCE_DETAIL
}
run() { bash "$REPO/scripts/release.sh" "$@" > "$TEST_ROOT/output" 2>&1; }
run_plain() { bash "$PLAIN/scripts/release.sh" "$@" > "$TEST_ROOT/output" 2>&1; }
reject() { if run "$@"; then cat "$TEST_ROOT/output"; echo 'Expected failure' >&2; exit 1; fi; }
ok() { run "$@" || { cat "$TEST_ROOT/output"; cat "$LOG"; exit 1; }; }
absent() { if grep -q -- "$1" "$LOG"; then cat "$LOG"; echo "Unexpected: $1" >&2; exit 1; fi; }
present() { grep -q -- "$1" "$LOG" || { cat "$LOG"; echo "Missing: $1" >&2; exit 1; }; }
said() { grep -Fq -- "$1" "$TEST_ROOT/output" || { cat "$TEST_ROOT/output"; echo "Output lacks: $1" >&2; exit 1; }; }
pass() { count=$((count + 1)); echo "ok $count - $1"; }
lineno() { grep -n -- "$1" "$LOG" | head -1 | cut -d: -f1; }
no_leak() {
    if grep -rq -e "$FIXTURE_PASSCODE" -e "$FIXTURE_TICKET" -e "$FIXTURE_REVIEW_PASSWORD" -e "$FIXTURE_SENTRY_TOKEN" \
        "$TEST_ROOT/output" "$LOG" "$REPO/tmp" "$PLAIN/tmp" 2>/dev/null; then
        echo "secret leaked: $1" >&2; exit 1
    fi
}
built() { ok build "$VERSION"; }
WN=(--whats-new "ja=$TEST_ROOT/whats-new.txt" --whats-new "en-US=$TEST_ROOT/whats-new-en.txt")
prep() { run prepare "$VERSION" --release-type MANUAL --changes "$TEST_ROOT/changes.txt" "${WN[@]}" "$@"; }

# --- arguments -----------------------------------------------------------------------------
reset_case; reject; said 'Usage: asc-ship'; absent asc; pass 'no arguments prints usage and fails'
reset_case; ok --help; said 'Usage: asc-ship'; pass '--help prints usage'
reset_case; reject build; said 'release: subcommand and version are required'; pass 'version is required'
for bad in 1 1.2.3.4 v1.2 1.x; do reset_case; reject build "$bad"; said 'release: invalid version'; absent asc; pass "invalid version is rejected: $bad"; done
reset_case; reject launch "$VERSION"; said 'unknown subcommand: launch'; pass 'unknown subcommand is rejected'
reset_case; reject build "$VERSION" --json; said '--json is only for status and check'; absent asc; pass '--json is refused for write subcommands'

# --- config ------------------------------------------------------------------------------------
cp "$REPO/asc-ship.config.json" "$TEST_ROOT/config.bak"
python3 - "$REPO/asc-ship.config.json" <<'PY'
import json, sys
p = sys.argv[1]; d = json.load(open(p)); d['ios']['shceme'] = 'typo'; d['prepare']['hooks']['beforeCreate'] = ['x', '{secret}']; json.dump(d, open(p, 'w'))
PY
reset_case; reject build "$VERSION"; said 'ios: Unrecognized key: "shceme"'; said 'unknown placeholder {secret}'; absent asc; absent git; pass 'config rejects unknown keys and unknown placeholders before running anything'
echo '{"appId": 1}' > "$REPO/asc-ship.config.json"; reset_case; reject build "$VERSION"; said 'appId'; pass 'config types are checked'
echo 'module.exports = {}' > "$REPO/asc-ship.config.json"; reset_case; reject build "$VERSION"; said 'is not valid JSON'; pass 'config is JSON, never code'
cp "$TEST_ROOT/config.bak" "$REPO/asc-ship.config.json"
reset_case; cp -R "$REPO" "$TEST_ROOT/elsewhere"; mv "$TEST_ROOT/elsewhere/asc-ship.config.json" "$TEST_ROOT/elsewhere/other.json"
(cd "$TEST_ROOT/elsewhere" && node "$CLI" --config other.json --dry-run build "$VERSION" > "$TEST_ROOT/output" 2>&1) || { cat "$TEST_ROOT/output"; exit 1; }
said "+ cd $TEST_ROOT/elsewhere/ios && xcodegen generate"; rm -rf "$TEST_ROOT/elsewhere"; pass '--config picks another file; its directory is the app root'

# --- build -------------------------------------------------------------------------------------
reset_case; export DIRTY=' M ios/project.yml'; reject build "$VERSION"; absent asc; absent xcodebuild; [ ! -e "$REPO/tmp" ]; pass 'dirty tree fails before asc and artifacts'
reset_case; export DIRTY='?? file'; reject build "$VERSION"; absent asc; [ ! -e "$REPO/tmp" ]; pass 'untracked file blocks build'
reset_case; export BRANCH=feature; reject build "$VERSION"; said 'build requires main'; absent asc; pass 'requires main'
reset_case; export ORIGIN_SHA=bbbb; reject build "$VERSION"; said 'HEAD differs from origin/main'; absent asc; pass 'requires origin/main match'
reset_case; reject build 99.0; said 'version differs from MARKETING_VERSION'; absent asc; pass 'requires marketing version match'
reset_case; export EXISTING_TAG=1; reject build "$VERSION"; said 'release tag already exists'; absent xcodebuild; [ ! -e "$REPO/tmp" ]; pass 'existing exact tag blocks artifacts'
reset_case; export CLI_VERSION=6.5.4; reject build "$VERSION"; said 'asc 6.5.3 required; found 6.5.4'; absent 'builds next-build-number'; pass 'asc version is pinned'
reset_case; before=$(cksum < "$REPO/ios/project.yml"); built
present 'CURRENT_PROJECT_VERSION=42 archive'; [ "$before" = "$(cksum < "$REPO/ios/project.yml")" ]; absent 'review submit'; absent 'git tag'
grep -q "$SHA" "$REPO/tmp/release/$VERSION-42/candidate.md"; present 'git log --format=%h %s ios/v1.0-40..HEAD'
present "xcodegen generate cwd=$REPO/ios"
present "-exportOptionsPlist $REPO/ios/ExportOptions.plist"; [ ! -e "$REPO/tmp/release/$VERSION-42/derived" ]; [ -d "$REPO/tmp/release/$VERSION-42/Demo.xcarchive/dSYMs" ]
said "Candidate: $REPO/tmp/release/$VERSION-42/candidate.md; upload with: scripts/release.sh upload $VERSION 42"
pass 'build archives with the next build number, records the candidate, removes DerivedData'
reset_case; export NO_TAG=1; built; present 'git log -50'; grep -q 'latest 50' "$REPO/tmp/release/$VERSION-42/candidate.md"; pass 'candidate fallback records latest 50'
reset_case; reject build "$VERSION" --bogus; said 'unknown build arguments'; absent asc; pass 'unknown build option is rejected before asc'
reset_case; ok build "$VERSION" --dry-run; absent xcodebuild; absent xcodegen; absent ios-test; [ ! -e "$REPO/tmp" ]
printf -v unit_command ' %q' env IOS_TEST_DERIVED="$REPO/tmp/release/$VERSION-42/derived" "$REPO/scripts/ios-test.sh" Unit
unit_line=$(grep -nFx -- "+$unit_command" "$TEST_ROOT/output" | cut -d: -f1)
generate_line=$(grep -n 'xcodegen' "$TEST_ROOT/output" | cut -d: -f1)
archive_line=$(grep -n '^+ xcodebuild .* archive$' "$TEST_ROOT/output" | cut -d: -f1)
smoke_line=$(grep -n -- 'ios-test.sh Smoke' "$TEST_ROOT/output" | cut -d: -f1)
[ "$generate_line" -lt "$unit_line" ]; [ "$unit_line" -lt "$smoke_line" ]; [ "$smoke_line" -lt "$archive_line" ]; pass 'dry build writes nothing and shows xcodegen, unit tests, Smoke, then archive'
reset_case; export UNIT_TEST_EXIT=1; reject build "$VERSION"; present 'ios-test Unit'; absent 'ios-test Smoke'; absent ' archive$'; absent '-exportArchive'; pass 'failed unit tests block Smoke, archive and export'
reset_case; export SMOKE_EXIT=1; reject build "$VERSION"; present 'ios-test Smoke'; absent ' archive$'; pass 'failed Smoke blocks archive'
reset_case; cp "$REPO/ios/project.yml" "$TEST_ROOT/project.yml.bak"; sed -i.tmp 's/TARGETED_DEVICE_FAMILY: "1"/TARGETED_DEVICE_FAMILY: "1,2"/' "$REPO/ios/project.yml"
reject build "$VERSION"; mv "$TEST_ROOT/project.yml.bak" "$REPO/ios/project.yml"; rm -f "$REPO/ios/project.yml.tmp"
said 'project.yml must target iPhone only'; absent asc; pass 'configured build check stops build before asc'
reset_case; run_plain build "$VERSION" || { cat "$TEST_ROOT/output"; exit 1; }
present "xcodebuild -workspace $PLAIN/ios/Plain.xcworkspace -scheme Plain"; present "PlainApp.xcarchive CURRENT_PROJECT_VERSION=42 SENTRY_ENV=production archive"; absent xcodegen; absent ios-test
said 'upload with: asc-ship upload'; pass 'workspace app reads an xcconfig version, adds build settings, skips xcodegen'

# --- upload ------------------------------------------------------------------------------------
upload_ready() { reset_case; built; : > "$LOG"; }
upload_ready; ok upload "$VERSION" 42 --test-notes "$NOTES"
present "asc publish testflight --app 1234567890 --ipa $REPO/tmp/release/$VERSION-42/export/Demo.ipa --upload-only --wait"
present 'builds test-notes update'; present '--locale ja --whats-new テスト版です。'
present "git tag -a ios/v$VERSION-42 $SHA -m Demo $VERSION (42)"; present "git push origin refs/tags/ios/v$VERSION-42"
present "sentry-cli debug-files upload --org demo-org --project demo-ios $REPO/tmp/release/$VERSION-42/Demo.xcarchive/dSYMs\$"
[ "$(lineno 'sentry-cli info')" -lt "$(lineno 'publish testflight')" ]
[ "$(lineno 'publish testflight')" -lt "$(lineno 'debug-files upload')" ]
[ "$(lineno 'debug-files upload')" -lt "$(lineno 'git tag')" ]
[ "$(lineno 'git tag')" -lt "$(lineno 'git push')" ]
[ "$(lineno 'git push')" -lt "$(lineno 'test-notes update')" ]
[ "$(grep -c 'git push' "$LOG")" = 1 ]; absent curl; absent 'versions '; no_leak upload
pass 'upload checks sentry auth, publishes, sends dSYMs, tags, pushes the tag, then sets the notes'
upload_ready; reject upload "$VERSION" 42; said 'upload requires --test-notes'; absent asc; absent sentry-cli; pass 'upload without --test-notes fails before asc'
for bad in missing.txt tf-blank.txt tf-4001.txt; do
    upload_ready; reject upload "$VERSION" 42 --test-notes "$TEST_ROOT/$bad"; absent asc; absent sentry-cli; absent 'git tag'; pass "bad --test-notes fails before asc: $bad"
done
upload_ready; reject upload "$VERSION" 42 extra; said 'unknown upload arguments'; pass 'unknown upload argument is rejected'
upload_ready; reject upload "$VERSION"; said 'upload requires a build number'; pass 'upload requires a build number'
upload_ready; reject upload "$VERSION" 042 --test-notes "$NOTES"; said 'invalid build number'; pass 'upload rejects a malformed build number'
reset_case; reject upload "$VERSION" 42 --test-notes "$NOTES"; said 'candidate.md is missing; run build first'; absent asc; pass 'upload without a built candidate fails before asc'
upload_ready; export UPLOAD_EXIT=1; reject upload "$VERSION" 42 --test-notes "$NOTES"; present 'publish testflight'; absent 'debug-files'; absent 'git tag'; absent 'test-notes'; pass 'failed publish sends nothing else'
upload_ready; export NOTES_EXIT=1; ok upload "$VERSION" 42 --test-notes "$NOTES"; present 'git push'; said 'release: WARNING: What to Test notes were not saved'; pass 'failed notes update only warns'
upload_ready; export SENTRY_EXIT=1; ok upload "$VERSION" 42 --test-notes "$NOTES"; said 'release: WARNING: dSYM upload to Sentry failed'; present 'git push origin'; pass 'failed dSYM upload only warns'
upload_ready; export SENTRY_CLI=missing-sentry-cli; reject upload "$VERSION" 42 --test-notes "$NOTES"; absent 'publish testflight'; said 'missing-sentry-cli is required to upload dSYMs; install it (brew install --cask sentry-cli) and retry'; pass 'missing sentry-cli stops before publishing'
for json in '{"auth":{"successful":false}}' '{"auth":null}' 'not json'; do
    upload_ready; export SENTRY_INFO_JSON="$json"; reject upload "$VERSION" 42 --test-notes "$NOTES"; absent 'publish testflight'; said 'sentry-cli is not authenticated; run: sentry-cli login'; no_leak sentry; pass "unauthenticated sentry-cli stops before publishing: $json"
done
upload_ready; export SENTRY_INFO_EXIT=1; reject upload "$VERSION" 42 --test-notes "$NOTES"; absent 'publish testflight'; pass 'sentry-cli info failing stops before publishing'
upload_ready; rm -rf "$REPO/tmp/release/$VERSION-42/Demo.xcarchive"; reject upload "$VERSION" 42 --test-notes "$NOTES"; said 'dSYMs are missing'; absent 'publish'; pass 'missing dSYMs stop before publishing'
upload_ready; rm -f "$REPO/tmp/release/$VERSION-42/export/Demo.ipa"; reject upload "$VERSION" 42 --test-notes "$NOTES"; said 'IPA is missing'; absent 'publish'; pass 'missing IPA stops before publishing'
upload_ready; ok upload "$VERSION" 42 --test-notes "$NOTES" --dry-run; absent sentry-cli; absent publish; absent 'git tag'; said '+ sentry-cli debug-files upload'; said '+ asc publish testflight'; pass 'dry upload shows the commands and runs none of them'
reset_case; run_plain build "$VERSION"; : > "$LOG"; run_plain upload "$VERSION" 42 --test-notes "$NOTES" || { cat "$TEST_ROOT/output"; exit 1; }
absent sentry-cli; present "export/PlainApp.ipa"; present 'git tag -a'; pass 'upload without sentry config skips dSYMs'

# --- submit ------------------------------------------------------------------------------------
reset_case; export EXISTING_TAG=1; reject submit "$VERSION"; said 'submit requires a build number'; absent asc; pass 'submit without a build number fails'
for bad in 0 abc 01 -1; do reset_case; export EXISTING_TAG=1; reject submit "$VERSION" "$bad"; absent asc; pass "submit with invalid build number fails: $bad"; done
reset_case; export EXISTING_TAG=1; reject submit "$VERSION" 42 extra; absent asc; pass 'submit with an extra argument fails'
reset_case; reject submit "$VERSION" 42; said 'build has not been uploaded with this script (tag missing)'; absent asc; absent curl; pass 'submit needs the release tag'
reset_case; export EXISTING_TAG=1 EXISTING_DETAIL=1; ok submit "$VERSION" 42
present 'curl -sS --max-time 20 -X POST -H Content-Type: application/json --data-binary @- -w \\n%{http_code} https://demo.example.test/api/review-sign-in'
said 'review account: OK'
[ "$(lineno 'curl ')" -lt "$(lineno 'attach-build')" ]; [ "$(lineno 'attach-build')" -lt "$(lineno 'validate ')" ]; [ "$(lineno 'validate ')" -lt "$(lineno 'review submit')" ]
no_leak submit; pass 'submit checks the review account, attaches, validates, then submits; nothing secret is printed'
reset_case; export EXISTING_TAG=1 EXISTING_DETAIL=1 VALIDATE_EXIT=1; reject submit "$VERSION" 42; absent 'review submit'; pass 'validation failure blocks submission'
reset_case; export EXISTING_TAG=1 EXISTING_DETAIL=1 ATTACH_EXIT=1; reject submit "$VERSION" 42; absent 'validate '; absent 'review submit'; pass 'failed attach-build blocks validate and submit'
for mode in 401 noticket emptyticket down; do
    reset_case; export EXISTING_TAG=1 EXISTING_DETAIL=1 CURL_MODE=$mode; reject submit "$VERSION" 42; absent 'attach-build'; absent 'review submit'; no_leak "$mode"; pass "review account failure ($mode) stops before attaching"
done
reset_case; export EXISTING_TAG=1 EXISTING_DETAIL=1 CURL_MODE=401; reject submit "$VERSION" 42; said 'review account check: HTTP 401 (expected 200); not submitting'; pass 'HTTP status is reported'
reset_case; export EXISTING_TAG=1 EXISTING_DETAIL=1 NO_DEMO_PASSWORD=1; reject submit "$VERSION" 42; said 'no demo account password'; absent curl; absent 'attach-build'; pass 'empty demo password stops without calling the server'
reset_case; export EXISTING_TAG=1; reject submit "$VERSION" 42; said 'no demo account password'; absent curl; pass 'missing review information stops without calling the server'
reset_case; export EXISTING_TAG=1 NO_VERSION=1; reject submit "$VERSION" 42; said 'could not find the version'; absent curl; pass 'missing version stops without calling the server'
reset_case; export EXISTING_TAG=1 EXISTING_DETAIL=1; ok submit "$VERSION" 42 --dry-run; present 'validate '; absent 'attach-build'; absent 'review submit'; absent curl; absent appStoreReviewDetail
said '+ (dry-run) skip review account check: POST https://demo.example.test/api/review-sign-in'; pass 'dry submit validates only'
reset_case; export EXISTING_TAG=1; run_plain submit "$VERSION" 42 || { cat "$TEST_ROOT/output"; exit 1; }; absent curl; absent appStoreReviewDetail; present 'review submit'; pass 'submit without reviewAccount config skips the account check'

# --- prepare -----------------------------------------------------------------------------------
reset_case; prep || { cat "$TEST_ROOT/output"; exit 1; }
present '--release-type MANUAL --copyright 2026 Demo --copy-metadata-from 1.0 --copy-fields promotionalText$'
present 'api POST /v1/appStoreReviewDetails'; absent 'review submit'; absent 'versions update'
python3 - "$BODY" "$VERSION" <<'PY'
import json,sys
with open(sys.argv[1]) as f: body=json.load(f)['data']
d=body['attributes']
assert body['relationships']['appStoreVersion']['data']=={'type':'appStoreVersions','id':'new-version'}
assert d['notes']=='DEMO VIDEO\nKeep before.\n\nWHAT CHANGED IN '+sys.argv[2]+'\nNew fixes.\nSecond line.\n\nHOW TO REVIEW\nKeep after.\n'
assert d['demoAccountName']=='demo@example.test' and d['demoAccountPassword']=='fixture-password-9f3a' and d['contactEmail']=='review@example.test'
PY
python3 - "$REPO/tmp/release/prepare-$VERSION/version/$VERSION" <<'PY'
import json, pathlib, sys
base = pathlib.Path(sys.argv[1])
raw = (base / 'ja.json').read_text(encoding='utf-8')
assert json.loads(raw) == {'whatsNew': '改善しました。\n\n読み込みを改善しました。'} and chr(92) + 'u' not in raw
assert json.loads((base / 'en-US.json').read_text(encoding='utf-8')) == {'whatsNew': 'Improved tracking.'}
PY
no_leak prepare; pass 'prepare copies the review information with a new WHAT CHANGED section and writes What'"'"'s New; the password stays out of output, logs and files'
[ "$(lineno 'hook before-create')" -lt "$(lineno 'versions create')" ]; [ "$(lineno 'versions create')" -lt "$(lineno 'ageRatingDeclaration')" ]
[ "$(lineno 'ageRatingDeclaration')" -lt "$(lineno 'hook after-create')" ]; [ "$(lineno 'hook after-create')" -lt "$(lineno 'metadata apply')" ]
[ "$(lineno 'metadata apply')" -lt "$(lineno 'hook after-apply')" ]; [ "$(lineno 'hook after-apply')" -lt "$(lineno 'appStoreReviewDetails')" ]
present "hook before-create $VERSION $REPO/tmp/release/prepare-$VERSION cwd=$REPO app=1234567890 whatsNew={\"ja\":\"改善しました。"
grep -q "^ASC_SHIP_VERSION=$VERSION$" "$REPO/tmp/release/prepare-$VERSION/hook-env-before-create"; pass 'hooks run around create and apply with placeholders and environment'
present 'api PATCH /v1/ageRatingDeclarations/edit-rating'; pass 'prepare sets the age rating on the editable app info after creating the version'
reset_case; export RATING_SET=1; prep; present 'ageRatingDeclaration'; absent 'PATCH /v1/ageRatingDeclarations'; pass 'age rating already set is not patched again'
reset_case; export APP_INFO_READ_ONLY=1; reject prepare "$VERSION" --release-type MANUAL --changes "$TEST_ROOT/changes.txt" "${WN[@]}"
said 'Expected exactly one app info in PREPARE_FOR_SUBMISSION'; absent 'ageRatingDeclaration'; absent 'metadata apply'; pass 'no editable app info stops before touching the live age rating'
reset_case; export EXISTING_DETAIL=1; prep; present 'api PATCH /v1/appStoreReviewDetails/new-detail'; absent 'api POST'; grep -q '"id":"new-detail"' "$BODY"; if grep -q relationships "$BODY"; then exit 1; fi; pass 'prepare patches an existing review detail'
reset_case; export EXISTING_VERSION_STATE=PREPARE_FOR_SUBMISSION; prep || { cat "$TEST_ROOT/output"; exit 1; }
absent 'versions create'; present 'versions update --version-id new-version --release-type MANUAL --copyright 2026 Demo$'; present 'metadata apply'
said "release: iOS version $VERSION already exists (new-version); updating it instead of creating"; pass 'prepare updates a version still in PREPARE_FOR_SUBMISSION'
reset_case; export EXISTING_VERSION_STATE=WAITING_FOR_REVIEW; reject prepare "$VERSION" --release-type MANUAL --changes "$TEST_ROOT/changes.txt" "${WN[@]}"
said "version $VERSION already exists in WAITING_FOR_REVIEW"; absent 'versions create'; absent 'versions update'; absent 'metadata apply'; pass 'prepare refuses a version past PREPARE_FOR_SUBMISSION'
reset_case; prep; reset_ok=$(ls "$REPO/tmp/release/prepare-$VERSION"); : > "$LOG"; prep || { cat "$TEST_ROOT/output"; exit 1; }; said "+ rm -rf $REPO/tmp/release/prepare-$VERSION"; pass 'prepare regenerates its metadata directory on a rerun'
reset_case; export HOOK_FAIL=before-create; reject prepare "$VERSION" --release-type MANUAL --changes "$TEST_ROOT/changes.txt" "${WN[@]}"; said 'hook refused'; absent 'versions create'; pass 'a failing hook stops prepare'
reset_case; export HOOK_FAIL=after-apply; reject prepare "$VERSION" --release-type MANUAL --changes "$TEST_ROOT/changes.txt" "${WN[@]}"; present 'metadata apply'; absent appStoreReviewDetails; pass 'a failing afterApply hook stops before the review notes'
reset_case; run prepare "$VERSION" --release-type AFTER_APPROVAL --changes "$TEST_ROOT/changes.txt" "${WN[@]}" --dry-run || { cat "$TEST_ROOT/output"; exit 1; }
said '+ asc api PATCH /v1/ageRatingDeclarations/NEW_AGE_RATING_DECLARATION_ID'; said '+ asc api POST /v1/appStoreReviewDetails --confirm --body-file -'
absent 'versions create'; absent 'metadata apply'; absent hook; absent 'api POST'; absent 'api PATCH'; absent '/appInfos'; [ ! -e "$REPO/tmp" ]; no_leak dry-prepare; pass 'dry prepare writes nothing and hides the password'
reset_case; reject prepare "$VERSION" --changes "$TEST_ROOT/changes.txt" "${WN[@]}"; said '--release-type is required: MANUAL, AFTER_APPROVAL, SCHEDULED'; absent asc; pass 'release type must be explicit'
reset_case; reject prepare "$VERSION" --release-type SCHEDULED --changes "$TEST_ROOT/changes.txt" "${WN[@]}"; said 'SCHEDULED requires --earliest-release-date'; absent asc; pass 'scheduled release requires a date'
reset_case; reject prepare "$VERSION" --release-type MANUAL --earliest-release-date 2026-12-01T00:00:00Z --changes "$TEST_ROOT/changes.txt" "${WN[@]}"; said 'date requires SCHEDULED'; pass 'a date requires SCHEDULED'
reset_case; prep --release-type SCHEDULED --earliest-release-date 2026-12-01T00:00:00Z; present '--release-type SCHEDULED .*--earliest-release-date 2026-12-01T00:00:00Z'; pass 'scheduled release forwards the date'
reset_case; reject prepare "$VERSION" --release-type MANUAL --changes; said 'option value is required'; pass 'an option without a value is rejected'
reset_case; reject prepare "$VERSION" --release-type MANUAL --bogus x; said 'unknown option: --bogus'; pass 'an unknown option is rejected'
reset_case; reject prepare "$VERSION" --release-type MANUAL "${WN[@]}"; said '--changes must be a nonempty file'; absent asc; pass 'changes are required'
for blank in internal whitespace leading trailing crlf; do
    reset_case
    case "$blank" in
        internal) printf 'First.\n\nSecond.\n' ;;
        whitespace) printf 'First.\n \t\nSecond.\n' ;;
        leading) printf '\nFirst.\n' ;;
        trailing) printf 'First.\n\n' ;;
        crlf) printf 'First.\r\n \t\r\nSecond.\r\n' ;;
    esac > "$TEST_ROOT/blank-changes.txt"
    reject prepare "$VERSION" --release-type MANUAL --changes "$TEST_ROOT/blank-changes.txt" "${WN[@]}"
    said 'Changes must not contain blank lines'; absent asc; pass "blank changes fail before asc: $blank"
done
reset_case; reject prepare "$VERSION" --release-type MANUAL --changes "$TEST_ROOT/changes.txt" --whats-new "ja=$TEST_ROOT/whats-new.txt"; said '--whats-new en-US=<file>'; absent asc; pass 'every configured locale needs What'"'"'s New'
reset_case; reject prepare "$VERSION" --release-type MANUAL --changes "$TEST_ROOT/changes.txt" "${WN[@]}" --whats-new "fr=$TEST_ROOT/whats-new.txt"; said 'locale fr is not one of: ja, en-US'; absent asc; pass 'an unconfigured locale is rejected'
reset_case; reject prepare "$VERSION" --release-type MANUAL --changes "$TEST_ROOT/changes.txt" "${WN[@]}" --whats-new "ja=$TEST_ROOT/whats-new.txt"; said '--whats-new ja is given more than once'; pass 'a repeated locale is rejected'
reset_case; reject prepare "$VERSION" --release-type MANUAL --changes "$TEST_ROOT/changes.txt" --whats-new "$TEST_ROOT/whats-new.txt"; said '--whats-new must be <locale>=<file>'; pass 'What'"'"'s New without a locale is rejected'
printf ' \t\n　\n' > "$TEST_ROOT/blank-whats-new.txt"
python3 - "$TEST_ROOT" <<'PY'
import pathlib, sys
root = pathlib.Path(sys.argv[1])
for length in (4000, 4001):
    (root / ('whats-new-' + str(length) + '.txt')).write_text(' \n' + '巻' * length + '\n　', encoding='utf-8')
PY
for locale in ja en-US; do
    for invalid in missing blank-whats-new whats-new-4001; do
        reset_case
        ja="$TEST_ROOT/whats-new.txt"; en="$TEST_ROOT/whats-new-en.txt"
        if [ "$locale" = ja ]; then ja="$TEST_ROOT/$invalid.txt"; else en="$TEST_ROOT/$invalid.txt"; fi
        reject prepare "$VERSION" --release-type MANUAL --changes "$TEST_ROOT/changes.txt" --whats-new "ja=$ja" --whats-new "en-US=$en"
        case "$invalid" in
            missing) said "--whats-new $locale=<file> must be an existing file" ;;
            blank-whats-new) said "What's New must not be blank ($locale)" ;;
            whats-new-4001) said "What's New exceeds 4000 characters ($locale)" ;;
        esac
        absent asc; pass "$locale $invalid fails before asc"
    done
    reset_case
    ja="$TEST_ROOT/whats-new.txt"; en="$TEST_ROOT/whats-new-en.txt"
    if [ "$locale" = ja ]; then ja="$TEST_ROOT/whats-new-4000.txt"; else en="$TEST_ROOT/whats-new-4000.txt"; fi
    run prepare "$VERSION" --release-type MANUAL --changes "$TEST_ROOT/changes.txt" --whats-new "ja=$ja" --whats-new "en-US=$en" || { cat "$TEST_ROOT/output"; exit 1; }
    python3 -c "import json,sys; assert json.load(open(sys.argv[1], encoding='utf-8'))['whatsNew'] == '巻' * 4000" "$REPO/tmp/release/prepare-$VERSION/version/$VERSION/$locale.json"
    pass "$locale exactly 4000 characters pass after trimming"
done
printf '新しい通知を追加しました。\n' > "$TEST_ROOT/whats-new-notice.txt"
reset_case; reject prepare "$VERSION" --release-type MANUAL --changes "$TEST_ROOT/changes.txt" --whats-new "ja=$TEST_ROOT/whats-new-notice.txt" --whats-new "en-US=$TEST_ROOT/whats-new-en.txt"
said 'store text must not mention notifications: --whats-new ja'; absent asc; pass 'forbidden words in What'"'"'s New stop before asc'
reset_case; cp "$REPO/store/en-US.json" "$TEST_ROOT/en.bak"; echo '{"promotionalText": "Get Notifications."}' > "$REPO/store/en-US.json"
reject prepare "$VERSION" --release-type MANUAL --changes "$TEST_ROOT/changes.txt" "${WN[@]}"; mv "$TEST_ROOT/en.bak" "$REPO/store/en-US.json"
said 'store text must not mention notifications: store/en-US.json'; absent asc; pass 'forbidden words in a configured file stop before asc'
reset_case; export BAD_NOTES=missing; prep || { cat "$TEST_ROOT/output"; exit 1; }
python3 -c "import json,sys; n=json.load(open(sys.argv[1]))['data']['attributes']['notes']; assert n == 'WHAT CHANGED IN $VERSION\nNew fixes.\nSecond line.\n\nNo matching section', n" "$BODY"
pass 'notes without a WHAT CHANGED section get one at the top'
reset_case; export BAD_NOTES=duplicate; reject prepare "$VERSION" --release-type MANUAL --changes "$TEST_ROOT/changes.txt" "${WN[@]}"; said 'Expected at most one WHAT CHANGED IN x.y.z section'; absent 'versions create'; absent hook; pass 'duplicate change sections stop before any write'
reset_case; export NO_SOURCE_DETAIL=1; reject prepare "$VERSION" --release-type MANUAL --changes "$TEST_ROOT/changes.txt" "${WN[@]}"; said 'The previous version has no review information'; absent 'versions create'; pass 'missing review information on the previous version stops before any write'
python3 - "$TEST_ROOT" "$VERSION" <<'PY'
import pathlib, sys
root = pathlib.Path(sys.argv[1])
suffix = ('1. TEST DEVICE\niPhone 15 Pro, iOS 18.\n\n2. WHAT THE APP DOES\nDemo.\n' + 'Keep this text.\n' * 200 +
          '\n3. HOW TO REVIEW (no login needed)\nKeep all review steps.\n')
prefix = 'DEMO VIDEO\nKeep before.\n\n'
cases = {
    'first': ('', '\n\n' + suffix, ''),
    'middle': (prefix, '\n\n' + suffix, ''),
    'last': (prefix, '', ''),
    'last-newline': (prefix, '\n', ''),
    'whitespace': ('', '\n \t　\n' + suffix, ''),
    'crlf': (prefix.replace('\n', '\r\n'), '\r\n \t\r\n' + suffix.replace('\n', '\r\n'), ''),
    'blank-at-eof': (prefix, '\n \t', ''),
    'numbered': (prefix, '\n\n' + suffix, '1) '),
}
for name, (before, after, number) in cases.items():
    newline = '\r\n' if name == 'crlf' else '\n'
    (root / (name + '.notes')).write_bytes((before + number + 'WHAT CHANGED IN 1.3' + newline +
        '- Old one.\n- Old two ...' + after).encode())
    (root / (name + '.expected')).write_bytes((before + number + 'WHAT CHANGED IN ' + sys.argv[2] +
        '\nNew fixes.\nSecond line.' + after).encode())
PY
for placement in first middle last last-newline whitespace crlf blank-at-eof numbered; do
    reset_case; export REVIEW_NOTES_FILE="$TEST_ROOT/$placement.notes"
    prep || { cat "$TEST_ROOT/output"; exit 1; }
    python3 - "$BODY" "$TEST_ROOT/$placement.expected" <<'PY'
import json, sys
with open(sys.argv[1]) as f: notes = json.load(f)['data']['attributes']['notes']
with open(sys.argv[2], newline='') as f: expected = f.read()
assert notes == expected, (repr(notes[:200]), repr(expected[:200]))
PY
    pass "prepare replaces only the changes section: $placement"
done
python3 -c "print('WHAT CHANGED IN 1.0\nOld.\n\n' + 'x' * 3990)" > "$TEST_ROOT/long.notes"
reset_case; export REVIEW_NOTES_FILE="$TEST_ROOT/long.notes"; reject prepare "$VERSION" --release-type MANUAL --changes "$TEST_ROOT/changes.txt" "${WN[@]}"; said 'Review notes exceed 4000 characters'; absent 'versions create'; pass 'too long review notes stop before any write'

# --- prepare: screenshots and inherited screenshots (plain app) ------------------------------
reset_case; run_plain prepare "$VERSION" --release-type MANUAL --changes "$TEST_ROOT/changes.txt" "${WN[@]}" || { cat "$TEST_ROOT/output"; exit 1; }
present "screenshots validate --path $PLAIN/store/shots --device-type IPHONE_67"; present "screenshots upload --app 1234567891 --version $VERSION --locale ja --path $PLAIN/store/shots --device-type IPHONE_67 --replace --confirm"
absent 'copy-metadata-from'; absent 'copyright'; absent 'ageRating'
[ "$(lineno 'screenshots list .*--version 1.0 ')" -lt "$(lineno 'versions create')" ]
[ "$(lineno 'versions create')" -lt "$(lineno "screenshots list .*--version $VERSION ")" ]
[ "$(lineno "screenshots list .*--version $VERSION ")" -lt "$(lineno 'screenshots upload')" ]
[ "$(lineno 'screenshots upload')" -lt "$(lineno 'metadata apply')" ]
pass 'prepare uploads configured screenshots and confirms the inherited ones are unchanged'
for mode in reordered changed; do
    reset_case; export EN_SCREENSHOTS=$mode
    if run_plain prepare "$VERSION" --release-type MANUAL --changes "$TEST_ROOT/changes.txt" "${WN[@]}"; then echo "expected failure for $mode" >&2; exit 1; fi
    said 'en-US screenshots differ from the previous version'; present 'versions create'; absent 'screenshots upload'; absent 'metadata apply'; absent 'api POST'
    pass "changed inherited screenshots stop before uploads ($mode)"
done
reset_case; export EN_SCREENSHOTS=missing
if run_plain prepare "$VERSION" --release-type MANUAL --changes "$TEST_ROOT/changes.txt" "${WN[@]}"; then exit 1; fi
said 'No en-US screenshot sets on version 1.0'; absent 'versions create'; pass 'missing source screenshots stop before creating the version'

# --- notes -------------------------------------------------------------------------------------
reset_case; export EXISTING_DETAIL=1; ok notes "$VERSION" --changes "$TEST_ROOT/changes.txt"
present 'api PATCH /v1/appStoreReviewDetails/new-detail --confirm --body-file -'
python3 -c "import json,sys; a=json.load(open(sys.argv[1]))['data']['attributes']; assert a['notes'] == 'Intro.\n\nWHAT CHANGED IN $VERSION\nNew fixes.\nSecond line.\n\nOutro.', a" "$BODY"
no_leak notes; pass 'notes replaces the WHAT CHANGED section of an existing version'
reset_case; reject notes "$VERSION"; said 'notes requires --changes <file>'; absent asc; pass 'notes requires --changes'
reset_case; reject notes "$VERSION" --changes "$TEST_ROOT/changes.txt"; said 'the version has no review information'; absent 'api PATCH'; pass 'notes refuses a version without review information'
reset_case; export EXISTING_DETAIL=1; ok notes "$VERSION" --changes "$TEST_ROOT/changes.txt" --dry-run; absent 'api PATCH'; said '+ asc api PATCH /v1/appStoreReviewDetails/new-detail --confirm --body-file -'; no_leak dry-notes; pass 'dry notes writes nothing'

# --- reviewNotes: the notes text comes from a file in the repository ---------------------------
cp "$REPO/asc-ship.config.json" "$TEST_ROOT/config.bak"
set_review_notes() { python3 - "$REPO/asc-ship.config.json" "$1" <<'PY'
import json, sys
p = sys.argv[1]; d = json.load(open(p)); d['reviewNotes'] = sys.argv[2]; json.dump(d, open(p, 'w'))
PY
}
set_review_notes store/review-notes.md
printf '1. HOW TO REVIEW\nFrom the repo.\n\n\n' > "$REPO/store/review-notes.md"
reset_case; prep || { cat "$TEST_ROOT/output"; exit 1; }
python3 - "$BODY" "$VERSION" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))['data']['attributes']
assert d['notes'] == 'WHAT CHANGED IN ' + sys.argv[2] + '\nNew fixes.\nSecond line.\n\n1. HOW TO REVIEW\nFrom the repo.', repr(d['notes'])
assert d['demoAccountName'] == 'demo@example.test' and d['demoAccountPassword'] == 'fixture-password-9f3a' and d['contactEmail'] == 'review@example.test'
PY
if grep -q 'Keep before' "$BODY"; then echo 'previous notes leaked into the body' >&2; exit 1; fi; no_leak prepare-review-notes
pass 'prepare with reviewNotes takes the notes text from the file and still copies the other review fields'
printf 'Intro.\n\nWHAT CHANGED IN 1.0\nOld from the file.\n\nOutro.\n' > "$REPO/store/review-notes.md"
reset_case; prep || { cat "$TEST_ROOT/output"; exit 1; }
python3 -c "import json,sys; n=json.load(open(sys.argv[1]))['data']['attributes']['notes']; assert n == 'Intro.\n\nWHAT CHANGED IN $VERSION\nNew fixes.\nSecond line.\n\nOutro.', repr(n)" "$BODY"
pass 'prepare with reviewNotes replaces the WHAT CHANGED section of the file in place'
reset_case; export EXISTING_DETAIL=1; ok notes "$VERSION" --changes "$TEST_ROOT/changes.txt"
python3 -c "import json,sys; n=json.load(open(sys.argv[1]))['data']['attributes']['notes']; assert n == 'Intro.\n\nWHAT CHANGED IN $VERSION\nNew fixes.\nSecond line.\n\nOutro.', repr(n)" "$BODY"
if grep -q 'Old\.' "$BODY"; then echo 'existing notes leaked into the body' >&2; exit 1; fi; present 'api PATCH /v1/appStoreReviewDetails/new-detail --confirm --body-file -'; no_leak notes-review-notes
pass 'notes with reviewNotes uses the file, not the existing notes'
rm "$REPO/store/review-notes.md"
reset_case; reject prepare "$VERSION" --release-type MANUAL --changes "$TEST_ROOT/changes.txt" "${WN[@]}"; said 'file not found: store/review-notes.md'; absent asc; pass 'prepare with a missing reviewNotes file stops before any asc call'
reset_case; export EXISTING_DETAIL=1; reject notes "$VERSION" --changes "$TEST_ROOT/changes.txt"; said 'file not found: store/review-notes.md'; absent asc; pass 'notes with a missing reviewNotes file stops before any asc call'
reset_case; reject prepare "$VERSION" --release-type MANUAL --changes "$TEST_ROOT/changes.txt" "${WN[@]}" --dry-run; said 'file not found: store/review-notes.md'; absent asc; pass 'a dry run reads the reviewNotes file too'
printf ' \n\t\n' > "$REPO/store/review-notes.md"
reset_case; reject prepare "$VERSION" --release-type MANUAL --changes "$TEST_ROOT/changes.txt" "${WN[@]}"; said 'review notes file is blank: store/review-notes.md'; absent asc; pass 'prepare with a blank reviewNotes file stops before any asc call'
reset_case; export EXISTING_DETAIL=1; reject notes "$VERSION" --changes "$TEST_ROOT/changes.txt"; said 'review notes file is blank: store/review-notes.md'; absent asc; pass 'notes with a blank reviewNotes file stops before any asc call'
python3 -c "print('x' * 3990)" > "$REPO/store/review-notes.md"
reset_case; reject prepare "$VERSION" --release-type MANUAL --changes "$TEST_ROOT/changes.txt" "${WN[@]}"; said 'Review notes exceed 4000 characters'; absent asc; pass 'too long reviewNotes file stops before any asc call'
for bad in /etc/notes.md ../notes.md store/../../notes.md; do
    set_review_notes "$bad"; reset_case; reject build "$VERSION"; said 'reviewNotes: must be a path inside the repository'; absent asc; absent git
    pass "reviewNotes must stay inside the repository: $bad"
done
cp "$TEST_ROOT/config.bak" "$REPO/asc-ship.config.json"; rm -f "$REPO/store/review-notes.md"

# --- status ------------------------------------------------------------------------------------
reset_case; ok status "$VERSION" --json
python3 -c "import json,sys; d=json.load(open(sys.argv[1])); assert d == {'version':'$VERSION','state':'PREPARE_FOR_SUBMISSION','releaseType':'MANUAL','build':'42','reviewSubmission':'WAITING_FOR_REVIEW'}, d" "$TEST_ROOT/output"
absent 'POST'; absent 'PATCH'; pass 'status --json reports enumerated values'
reset_case; ok status "$VERSION"; said 'state: PREPARE_FOR_SUBMISSION'; said 'review submission: WAITING_FOR_REVIEW'; pass 'status prints a summary'
reset_case; export NO_VERSION=1; ok status "$VERSION" --json; grep -q '"state":"NOT_FOUND"' "$TEST_ROOT/output"; pass 'status reports a missing version as NOT_FOUND'
reset_case; export TARGET_STATE='Hacked; rm -rf /'; ok status "$VERSION" --json; grep -q '"state":"UNKNOWN"' "$TEST_ROOT/output"; if grep -q Hacked "$TEST_ROOT/output"; then exit 1; fi; pass 'status never echoes a non-enum state'
reset_case; reject status "$VERSION" --dry-run; said 'status only reads'; pass 'status refuses --dry-run'

# --- check -------------------------------------------------------------------------------------
reset_case; export EXISTING_TAG=1 EXISTING_DETAIL=1; ok check "$VERSION" 42 --json
python3 -c "
import json,sys
d=json.load(open(sys.argv[1]))
assert d['ok'] is True and d['checks'] == {'tag':True,'versionFound':True,'reviewInformation':True,'demoPassword':True,'reviewAccount':'ok','validate':True}, d" "$TEST_ROOT/output"
present curl; absent attach-build; absent 'review submit'; absent 'api POST'; absent 'api PATCH'; no_leak check-json; pass 'check --json passes when submit would'
for mode in 401 noticket down; do
    reset_case; export EXISTING_TAG=1 EXISTING_DETAIL=1 CURL_MODE=$mode
    if run check "$VERSION" 42 --json; then echo 'check should fail' >&2; exit 1; fi
    python3 -c "import json,sys; d=json.load(open(sys.argv[1])); assert d['ok'] is False and d['checks']['reviewAccount'] == {'401':'http_401','noticket':'no_ticket','down':'request_failed'}['$mode'], d" "$TEST_ROOT/output"
    no_leak "check-$mode"; pass "check --json reports a failing sign-in ($mode) and exits non-zero"
done
reset_case; export EXISTING_DETAIL=1 NO_DEMO_PASSWORD=1 VALIDATE_EXIT=1
if run check "$VERSION" 42 --json; then exit 1; fi
python3 -c "import json,sys; c=json.load(open(sys.argv[1]))['checks']; assert c['tag'] is False and c['demoPassword'] is False and c['reviewAccount']=='no_password' and c['validate'] is False, c" "$TEST_ROOT/output"
absent curl; pass 'check reports every failing check and never calls the server without a password'
reset_case; export EXISTING_TAG=1 EXISTING_DETAIL=1; ok check "$VERSION" 42; said 'review account sign-in: ok'; said 'ready to submit'; no_leak check; pass 'check prints a summary'
reset_case; export EXISTING_TAG=1; run_plain check "$VERSION" 42 --json || true; grep -q '"reviewAccount":"no_review_information"' "$TEST_ROOT/output"; absent curl; pass 'check without reviewAccount config does not sign in'

# --- MCP ---------------------------------------------------------------------------------------
reset_case
DEMO_REPO="$REPO" PLAIN_REPO="$PLAIN" node --test "$HERE/mcp.test.mjs" > "$TEST_ROOT/mcp-output" 2>&1 || { cat "$TEST_ROOT/mcp-output"; exit 1; }
mcp_count=$(sed -nE 's/^(#|ℹ) pass ([0-9]+)$/\2/p' "$TEST_ROOT/mcp-output")
no_leak mcp; if grep -q -e "$FIXTURE_PASSCODE" -e "$FIXTURE_TICKET" -e "$FIXTURE_REVIEW_PASSWORD" "$TEST_ROOT/mcp-output"; then echo 'leak in MCP output' >&2; exit 1; fi
[ ! -e "$REPO/tmp" ]; absent 'api POST'; absent 'api PATCH'; absent 'versions create'; absent 'xcodebuild'; absent 'git tag'
pass "MCP server tests ($mcp_count passed); nothing written"

echo "$count tests passed"
