# asc-ship

Release an iOS app to the App Store in four steps from one JSON config, on top of the
App Store Connect CLI (`asc`):

```
asc-ship prepare 1.2 --release-type MANUAL --changes changes.txt --whats-new ja=ja.txt --whats-new en-US=en.txt
asc-ship build 1.2
asc-ship upload 1.2 42 --test-notes notes.txt
asc-ship submit 1.2 42
```

- **prepare** creates the App Store version (or updates one still in `PREPARE_FOR_SUBMISSION`),
  writes What's New, runs your listing hooks, uploads screenshots, sets age rating answers and
  copies the review information of the previous version with a new `WHAT CHANGED IN x.y.z`
  section. It never submits.
- **build** archives and exports from a clean `main` that matches `origin/main`, with the next
  free build number, after your test commands pass.
- **upload** sends the build to TestFlight (not attached to any version), sends dSYMs to Sentry,
  tags the commit `ios/v<version>-<build>` and pushes the tag, then sets What to Test.
- **submit** signs in with the reviewer's demo account against your server, attaches the build,
  runs `asc validate` and submits for review.
- **notes** replaces the `WHAT CHANGED` section of an existing version (after a rejection).
- **status** and **check** only read. Both take `--json`; `check` exits non-zero when submit
  would stop.

## Why

- **Catches a common rejection before you submit.** `submit` and `check` read the demo account
  password from the review information in App Store Connect (the value the reviewer will type)
  and sign in with it against your production server. A stale password stops the submission
  instead of costing a review cycle. The password is never printed, logged or written to disk.
- **An AI assistant can look, but cannot ship.** The bundled MCP server exposes read-only tools
  only: review status, preflight checks, builds, and a dry-run plan. Submitting stays a command
  a person runs.
- **One config per app instead of a copied script.** Features switch on by the presence of a
  key; app-specific steps are hooks.

Every command that changes something is printed first as `+ cmd` (quoted like bash `printf %q`,
so it can be pasted into a shell). `--dry-run` prints them and runs none; reads still run, so a
dry run validates against App Store Connect.

## Install

asc-ship is not on npm yet. Run it from GitHub, pinned to a commit:

```
npx github:Int314/asc-ship#<commit> --help
```

Requirements: Node.js 22 or later, `asc` 6.5.3, Xcode, git; `xcodegen` and `sentry-cli` when
the config uses them.

A thin wrapper in the app repository keeps the version pinned:

```bash
#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
exec npx --yes github:Int314/asc-ship#<commit> "$@"
```

## Credentials

`asc` reads `ASC_KEY_ID`, `ASC_ISSUER_ID` and `ASC_PRIVATE_KEY_PATH` from the environment.
asc-ship never reads or stores them. Sentry uses `SENTRY_AUTH_TOKEN` or `~/.sentryclirc`
(`SENTRY_CLI` overrides the binary).

## Config

`asc-ship.config.json` in the app repository (or `--config <file>`; its directory is the app
root). It is JSON, never evaluated, and unknown keys are errors. A feature is on when its key
is present.

```json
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
    "checks": [{ "file": "ios/project.yml", "pattern": "^\\s*TARGETED_DEVICE_FAMILY: *\"?1\"? *$", "message": "iPhone only" }],
    "preArchive": [["{root}/scripts/test.sh", "{artifacts}/derived"]]
  },
  "prepare": {
    "copyFields": ["promotionalText"],
    "forbiddenText": [{ "pattern": "notification", "flags": "i", "message": "no notifications in store text", "whatsNew": true, "files": ["store/en-US.json"] }],
    "hooks": { "beforeCreate": ["{root}/scripts/listing.sh", "{metadataDir}"] },
    "screenshots": { "deviceType": "IPHONE_67", "locales": { "ja": "store/ja" }, "keepInherited": ["en-US"] },
    "ageRating": { "sharedLocation": false }
  },
  "reviewAccount": { "signInUrl": "https://example.com/api/review-sign-in" },
  "sentry": { "org": "example", "project": "demo-ios" }
}
```

| Key | Meaning |
| --- | --- |
| `appId`, `name` | App Store Connect app ID; name used in the tag message and (unless `ios.productName`) the `.xcarchive`/`.ipa` names |
| `releaseCommand` | How people run asc-ship in this repository; used in printed next steps. Default `asc-ship` |
| `ios.project` / `ios.workspace` | Exactly one |
| `ios.versionFile` | `project.yml` (`MARKETING_VERSION: x`) or `.xcconfig` (`MARKETING_VERSION = x`); must equal the version given to `build` |
| `ios.xcodegen` | Directory to run `xcodegen generate` in before building |
| `ios.buildSettings` | Extra `NAME=value` settings for the archive |
| `locales` | What's New locales; every one needs `--whats-new <locale>=<file>`. The first is the What to Test locale |
| `build.checks` | Files that must exist (and match `pattern`, multiline) before anything else runs |
| `build.preArchive` | Commands (argv arrays) run before archiving, e.g. tests. Placeholders: `{root}` `{artifacts}` `{version}` `{build}` |
| `prepare.copyFields` | Fields copied from the previous version on create; `[]` copies none |
| `prepare.forbiddenText` | Words that must not appear in What's New (`whatsNew: true`) or in listed files; checked before App Store Connect is contacted |
| `prepare.hooks` | `beforeCreate`, `afterCreate`, `afterApply` commands. Placeholders: `{root}` `{version}` `{metadataDir}`; environment: `ASC_SHIP_ROOT`, `ASC_SHIP_APP_ID`, `ASC_SHIP_VERSION`, `ASC_SHIP_METADATA_DIR`, `ASC_SHIP_WHATS_NEW` (JSON). Hooks are writes: skipped in dry runs |
| `prepare.screenshots` | Validate and upload screenshots per locale; `keepInherited` locales must keep the previous version's screenshots byte for byte |
| `prepare.ageRating` | Age rating answers set on the editable app info when they differ |
| `reviewNotes` | Path of a file in the repository whose text becomes the review notes, instead of the previous version's notes. Contact details and the demo account are still carried over from the previous version, so they never need to be in the repo. asc-ship keeps managing the `WHAT CHANGED IN x.y` section (inserted at the top or replaced in place) |
| `reviewAccount.signInUrl` | `submit` posts `{"passcode": <demo account password>}` here and needs HTTP 200 with a `ticket` |
| `sentry` | Upload dSYMs after the TestFlight upload |

### Metadata directory

`prepare` writes `tmp/release/prepare-<version>/version/<version>/<locale>.json` with
`whatsNew`, then runs `asc metadata apply --include localizations` on that directory. Hooks may
add fields or files (for example `app-info/<locale>.json`) before it is applied.

## Secrets

The demo account password is read from App Store Connect only when it is needed, kept in
memory, and sent to `curl` and `asc` on stdin. It is never printed, logged, written to disk,
put in arguments or returned. The same holds for the sign-in ticket and for the review
information copied in `prepare`; write responses that echo it are discarded. Bodies passed on
stdin are not part of the `+ cmd` echo.

## MCP server

```
asc-ship mcp --app demo=/absolute/path/to/demo
```

A stdio MCP server with read-only tools: `review_status`, `preflight` (the `check` command),
`list_builds` and `plan`. Tools take an app name from the `--app` list, never a path. `plan`
runs a forced dry run and returns the commands it would execute and the command a person
should run. Results contain only enumerated states, booleans, numbers, build numbers and
command lines. Nothing is logged.

Example client config:

```json
{ "mcpServers": { "asc-ship": { "command": "npx", "args": ["--yes", "github:Int314/asc-ship#<commit>", "mcp", "--app", "demo=/path/to/demo"] } } }
```

## Development

```
npm install
npm test
```

Tests run the CLI against fake `asc`, `git`, `xcodebuild`, `xcodegen`, `curl` and `sentry-cli`;
they need no network and no credentials.

## License

MIT
