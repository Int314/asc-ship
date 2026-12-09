import { requireAscVersion } from '../asc.js';
import { type Context, releaseTag } from '../context.js';
import { tagExists } from '../git.js';
import { checkReviewAccount, outcomeCode } from '../review-account.js';

/**
 * The checks submit depends on, run without changing anything. The review account check
 * signs in with the demo account (that is how it proves the account works) but reports only
 * the outcome.
 */
export interface CheckResult {
    version: string;
    build: string;
    ok: boolean;
    checks: {
        /** The build was uploaded by this tool (its release tag exists). */
        tag: boolean;
        versionFound: boolean;
        reviewInformation: boolean;
        demoPassword: boolean;
        /** ok, skipped (no reviewAccount configured), or why it failed. */
        reviewAccount: string;
        /** asc validate passed. */
        validate: boolean;
    };
}

export function check(ctx: Context, version: string, build: string): CheckResult {
    const { config, run } = ctx;
    const tag = tagExists(run, releaseTag(version, build));
    requireAscVersion(run);
    const account = checkReviewAccount(ctx, version, config.reviewAccount?.signInUrl);
    const validate = account.versionFound
        && run.capture(['asc', 'validate', '--app', config.appId, '--platform', 'IOS', '--version', version], { quiet: true }).status === 0;
    const reviewAccount = outcomeCode(account.outcome);
    const checks = {
        tag,
        versionFound: account.versionFound,
        reviewInformation: account.reviewInformation,
        demoPassword: account.demoPassword,
        reviewAccount,
        validate,
    };
    const ok = tag && account.demoPassword && (reviewAccount === 'ok' || reviewAccount === 'skipped') && validate;
    return { version, build, ok, checks };
}

export function formatCheck(result: CheckResult): string {
    const mark = (pass: boolean) => (pass ? 'ok' : 'FAIL');
    const { checks } = result;
    const account = checks.reviewAccount === 'ok' || checks.reviewAccount === 'skipped' ? checks.reviewAccount : `FAIL (${checks.reviewAccount})`;
    return [
        `release tag ${releaseTag(result.version, result.build)}: ${mark(checks.tag)}`,
        `version in App Store Connect: ${mark(checks.versionFound)}`,
        `review information: ${mark(checks.reviewInformation)}`,
        `demo account password: ${mark(checks.demoPassword)}`,
        `review account sign-in: ${account}`,
        `asc validate: ${mark(checks.validate)}`,
        result.ok ? 'ready to submit' : 'not ready to submit',
    ].join('\n');
}
