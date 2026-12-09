import { requireAscVersion } from '../asc.js';
import { type Context, releaseTag } from '../context.js';
import { fail } from '../errors.js';
import { tagExists } from '../git.js';
import { checkReviewAccount, describeFailure } from '../review-account.js';

/**
 * Attaches a build that went through TestFlight and submits the version for review, after
 * checking that the reviewer's demo account signs in.
 */
export function submit(ctx: Context, version: string, build: string): void {
    const { config, run } = ctx;
    const app = config.appId;
    if (!tagExists(run, releaseTag(version, build))) fail('build has not been uploaded with this script (tag missing)');
    requireAscVersion(run);
    const account = config.reviewAccount;
    if (account && run.dryRun) {
        run.note(`(dry-run) skip review account check: POST ${account.signInUrl}`);
    } else if (account) {
        const failure = describeFailure(checkReviewAccount(ctx, version, account.signInUrl).outcome);
        if (failure) fail(failure);
        run.info('review account: OK');
    }
    run.write(['asc', 'versions', 'attach-build', '--app', app, '--platform', 'IOS', '--version', version, '--build-number', build]);
    if (run.show(['asc', 'validate', '--app', app, '--platform', 'IOS', '--version', version]) !== 0) fail('asc validate failed');
    run.write(['asc', 'review', 'submit', '--app', app, '--platform', 'IOS', '--version', version, '--build-number', build, '--confirm']);
}
