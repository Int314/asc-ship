import { attachedBuild, findVersion, requireAscVersion, reviewSubmissionState } from '../asc.js';
import type { Context } from '../context.js';

/** Where a version stands. Every field is an App Store Connect enum value, a build number or null. */
export interface VersionStatus {
    version: string;
    /** appStoreState, NOT_FOUND when the version does not exist, UNKNOWN when App Store Connect did not say. */
    state: string;
    releaseType: string | null;
    build: string | null;
    /** State of the latest review submission carrying the version, NONE when there is none. */
    reviewSubmission: string;
}

export function status(ctx: Context, version: string): VersionStatus {
    const { config, run } = ctx;
    requireAscVersion(run);
    const row = findVersion(run, config.appId, version);
    if (!row) return { version, state: 'NOT_FOUND', releaseType: null, build: null, reviewSubmission: 'NONE' };
    return {
        version,
        state: row.state ?? 'UNKNOWN',
        releaseType: row.releaseType,
        build: attachedBuild(run, row.id!),
        reviewSubmission: reviewSubmissionState(run, config.appId, row.id!) ?? 'NONE',
    };
}

export function formatStatus(s: VersionStatus): string {
    return [
        `version: ${s.version}`,
        `state: ${s.state}`,
        `release type: ${s.releaseType ?? '-'}`,
        `build: ${s.build ?? '-'}`,
        `review submission: ${s.reviewSubmission}`,
    ].join('\n');
}
