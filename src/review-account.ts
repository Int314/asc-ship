import { findVersion, reviewDetail } from './asc.js';
import type { Context } from './context.js';
import { ReleaseError } from './errors.js';

/**
 * Checks that the reviewer's demo login works against production: the password the reviewer
 * will type is read from the review information of the version and posted to the app's
 * sign-in endpoint, which must answer 200 with a ticket.
 *
 * The password and the ticket never leave this module: they travel in memory and on curl's
 * stdin, and only the outcome is returned.
 */
export type ReviewAccountOutcome =
    | { kind: 'version_not_found' }
    | { kind: 'review_information_unreadable' }
    | { kind: 'no_review_information' }
    | { kind: 'no_password' }
    | { kind: 'request_failed' }
    | { kind: 'http'; status: number }
    | { kind: 'no_ticket' }
    | { kind: 'ok' }
    /** The password is there, but no sign-in URL is configured. */
    | { kind: 'skipped' };

export interface ReviewAccountCheck {
    versionFound: boolean;
    reviewInformation: boolean;
    demoPassword: boolean;
    outcome: ReviewAccountOutcome;
}

export function checkReviewAccount(ctx: Context, version: string, signInUrl: string | undefined): ReviewAccountCheck {
    const check: ReviewAccountCheck = { versionFound: false, reviewInformation: false, demoPassword: false, outcome: { kind: 'version_not_found' } };
    let versionId: string;
    try {
        const row = findVersion(ctx.run, ctx.config.appId, version);
        if (!row?.id) return check;
        versionId = row.id;
    } catch (error) {
        if (error instanceof ReleaseError) return check;
        throw error;
    }
    check.versionFound = true;
    let password: unknown;
    try {
        const detail = reviewDetail(ctx.run, versionId);
        check.reviewInformation = detail !== null;
        password = detail?.attributes.demoAccountPassword;
    } catch (error) {
        if (!(error instanceof ReleaseError)) throw error;
        check.outcome = { kind: 'review_information_unreadable' };
        return check;
    }
    if (!check.reviewInformation) {
        check.outcome = { kind: 'no_review_information' };
    } else if (typeof password !== 'string' || password === '') {
        check.outcome = { kind: 'no_password' };
    } else {
        check.demoPassword = true;
        check.outcome = signInUrl === undefined ? { kind: 'skipped' } : signIn(ctx, signInUrl, password);
    }
    return check;
}

function signIn(ctx: Context, url: string, password: string): ReviewAccountOutcome {
    const request = `{"passcode": ${JSON.stringify(password)}}`;
    const { status, stdout } = ctx.run.capture(
        ['curl', '-sS', '--max-time', '20', '-X', 'POST', '-H', 'Content-Type: application/json', '--data-binary', '@-', '-w', '\\n%{http_code}', url],
        { input: request },
    );
    if (status !== 0) return { kind: 'request_failed' };
    const newline = stdout.lastIndexOf('\n');
    const httpStatus = stdout.slice(newline + 1);
    const responseBody = newline === -1 ? stdout : stdout.slice(0, newline);
    if (httpStatus !== '200') return { kind: 'http', status: /^[0-9]{3}$/.test(httpStatus) ? Number(httpStatus) : 0 };
    let ticket: unknown;
    try {
        ticket = JSON.parse(responseBody)?.ticket;
    } catch {
        ticket = undefined;
    }
    return typeof ticket === 'string' && ticket !== '' ? { kind: 'ok' } : { kind: 'no_ticket' };
}

/** The message submit stops with, or null when the account works. */
export function describeFailure(outcome: ReviewAccountOutcome): string | null {
    switch (outcome.kind) {
        case 'ok':
        case 'skipped':
            return null;
        case 'version_not_found':
            return 'review account check: could not find the version in App Store Connect';
        case 'review_information_unreadable':
            return 'review account check: could not read the review information';
        case 'no_review_information':
        case 'no_password':
            return 'review account check: the review information has no demo account password; not submitting';
        case 'request_failed':
            return 'review account check: request failed; not submitting';
        case 'http':
            return `review account check: HTTP ${outcome.status} (expected 200); not submitting`;
        case 'no_ticket':
            return 'review account check: no ticket in the response; not submitting';
    }
}

/** The outcome as one enumerated value for status output. */
export function outcomeCode(outcome: ReviewAccountOutcome): string {
    return outcome.kind === 'http' ? `http_${outcome.status}` : outcome.kind;
}
