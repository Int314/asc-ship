import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { requireAscVersion } from '../asc.js';
import { artifactDir, type Context, productName, releaseTag } from '../context.js';
import { fail } from '../errors.js';
import { tagExists } from '../git.js';
import { body, type TextInput } from '../text.js';

/**
 * Uploads a built candidate to TestFlight (not attached to any App Store version), sends its
 * dSYMs to Sentry, tags and pushes the commit, and sets the What to Test notes.
 */
export function upload(ctx: Context, version: string, build: string, testNotes: TextInput): void {
    const { config, run } = ctx;
    const app = config.appId;
    const dir = artifactDir(ctx, version, build);
    const candidate = path.join(dir, 'candidate.md');
    if (!existsSync(candidate)) fail('candidate.md is missing; run build first');
    // Validate the notes before any asc or sentry call.
    const notes = body(testNotes.read(), 'Test notes');

    requireAscVersion(run);
    const tag = releaseTag(version, build);
    if (tagExists(run, tag)) fail('release tag already exists');
    const sha = /^Commit: (.*)$/m.exec(readFileSync(candidate, 'utf8'))?.[1] ?? '';
    if (!/^[0-9a-f]{40}$/.test(sha)) fail('invalid candidate commit');
    run.read(['git', 'cat-file', '-e', `${sha}^{commit}`]);
    const name = productName(config);
    const ipa = path.join(dir, 'export', `${name}.ipa`);
    if (!existsSync(ipa)) fail('IPA is missing');

    // Everything the dSYM upload needs is checked before the IPA goes up.
    const sentry = config.sentry;
    const sentryCli = run.env.SENTRY_CLI || 'sentry-cli';
    const dsyms = path.join(dir, `${name}.xcarchive`, 'dSYMs');
    if (sentry) {
        if (!isDirectory(dsyms)) fail(`dSYMs are missing: ${dsyms}`);
        if (!run.available(sentryCli)) fail(`${sentryCli} is required to upload dSYMs; install it (brew install --cask sentry-cli) and retry`);
        // The token lives in SENTRY_AUTH_TOKEN or ~/.sentryclirc; only auth.successful is read.
        if (!run.dryRun && !sentryAuthenticated(ctx, sentryCli)) fail(`${sentryCli} is not authenticated; run: sentry-cli login`);
    }

    run.write(['asc', 'publish', 'testflight', '--app', app, '--ipa', ipa, '--upload-only', '--wait']);
    // The build is already in App Store Connect: a failed dSYM upload only warns.
    if (sentry && run.write([sentryCli, 'debug-files', 'upload', '--org', sentry.org, '--project', sentry.project, dsyms], { allowFailure: true }) !== 0) {
        run.info('release: WARNING: dSYM upload to Sentry failed; run the sentry-cli command above again');
    }
    run.write(['git', 'tag', '-a', tag, sha, '-m', `${config.name} ${version} (${build})`]);
    run.write(['git', 'push', 'origin', `refs/tags/${tag}`]);
    // A build number cannot be uploaded twice, so failed notes only warn.
    const notesCommand = [
        'asc', 'builds', 'test-notes', 'update', '--app', app, '--build-number', build, '--platform', 'IOS',
        '--version', version, '--locale', config.locales[0]!, '--whats-new', notes,
    ];
    if (run.write(notesCommand, { allowFailure: true }) !== 0) {
        run.info('release: WARNING: What to Test notes were not saved; run the asc builds test-notes command above again');
    }
}

function isDirectory(file: string): boolean {
    try {
        return statSync(file).isDirectory();
    } catch {
        return false;
    }
}

function sentryAuthenticated(ctx: Context, sentryCli: string): boolean {
    const { status, stdout } = ctx.run.capture([sentryCli, 'info', '--config-status-json'], { quiet: true });
    if (status !== 0) return false;
    try {
        const auth = JSON.parse(stdout)?.auth;
        return typeof auth === 'object' && auth !== null && auth.successful === true;
    } catch {
        return false;
    }
}
