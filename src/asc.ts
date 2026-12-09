import { fail } from './errors.js';
import type { Runner } from './exec.js';

/** Typed wrappers over the `asc` CLI calls. Every function here only reads. */

export const ASC_VERSION = '6.5.3';

/** Values from App Store Connect that may be shown: enumerated constants only. */
export function enumValue(value: unknown): string | null {
    return typeof value === 'string' && /^[A-Z][A-Z0-9_]*$/.test(value) ? value : null;
}

function resourceId(value: unknown): string | null {
    return typeof value === 'string' && /^[A-Za-z0-9-]+$/.test(value) ? value : null;
}

/** JSON.parse whose error never quotes the input (responses can hold secrets). */
export function parseJson(text: string, what: string): any {
    try {
        return JSON.parse(text);
    } catch {
        return fail(`could not read ${what}`);
    }
}

export function requireAscVersion(run: Runner): void {
    const found = run.read(['asc', '--version']).replace(/\n+$/, '');
    if (found !== ASC_VERSION && !found.startsWith(`${ASC_VERSION} (`)) fail(`asc ${ASC_VERSION} required; found ${found}`);
}

export interface VersionRow {
    id: string | null;
    versionString: string;
    /** appStoreState (or appVersionState); null when App Store Connect did not say. */
    state: string | null;
    releaseType: string | null;
}

function versionRows(json: any): VersionRow[] {
    const rows = Array.isArray(json?.data) ? json.data : fail('could not read the version list');
    return rows.map((row: any) => ({
        id: resourceId(row?.id),
        versionString: String(row?.attributes?.versionString ?? ''),
        state: enumValue(row?.attributes?.appStoreState) ?? enumValue(row?.attributes?.appVersionState),
        releaseType: enumValue(row?.attributes?.releaseType),
    }));
}

export function listVersions(run: Runner, app: string): VersionRow[] {
    return versionRows(parseJson(run.read(['asc', 'versions', 'list', '--app', app, '--platform', 'IOS', '--paginate']), 'the version list'));
}

/** The iOS version with this version string, or null. Fails when App Store Connect returns several. */
export function findVersion(run: Runner, app: string, version: string): VersionRow | null {
    const rows = versionRows(parseJson(run.read(['asc', 'versions', 'list', '--app', app, '--platform', 'IOS', '--version', version]), 'the version list'));
    if (rows.length > 1) fail(`More than one iOS version ${version}`);
    const row = rows[0];
    if (row && !row.id) fail('could not read the version list');
    return row ?? null;
}

/**
 * The review detail of a version, or null. It holds the demo account: callers keep it in
 * memory, pass it on only through stdin, and never print or return it.
 */
export interface ReviewDetail {
    id: string;
    attributes: Record<string, unknown>;
}

export function reviewDetail(run: Runner, versionId: string): ReviewDetail | null {
    const json = parseJson(run.read(['asc', 'api', 'GET', `/v1/appStoreVersions/${versionId}/appStoreReviewDetail`]), 'the review information');
    const data = json?.data;
    if (data === null || data === undefined) return null;
    const id = resourceId(data.id);
    if (!id || typeof data.attributes !== 'object' || data.attributes === null) fail('could not read the review information');
    return { id, attributes: data.attributes };
}

export function nextBuildNumber(run: Runner, app: string): string {
    const json = parseJson(run.read(['asc', 'builds', 'next-build-number', '--app', app, '--platform', 'IOS']), 'the next build number');
    return String(json?.nextBuildNumber ?? '');
}

/** The app info in PREPARE_FOR_SUBMISSION (the one that can be edited). */
export function editableAppInfoId(run: Runner, app: string): string {
    const json = parseJson(run.read(['asc', 'api', 'GET', `/v1/apps/${app}/appInfos`, '--paginate']), 'the app infos');
    const rows: any[] = Array.isArray(json?.data) ? json.data : [];
    const drafts = rows.filter((row) => (row?.attributes?.state ?? row?.attributes?.appStoreState) === 'PREPARE_FOR_SUBMISSION');
    const id = drafts.length === 1 ? resourceId(drafts[0].id) : null;
    return id ?? fail('Expected exactly one app info in PREPARE_FOR_SUBMISSION');
}

export function ageRatingDeclaration(run: Runner, appInfoId: string): { id: string; attributes: Record<string, unknown> } {
    const json = parseJson(run.read(['asc', 'api', 'GET', `/v1/appInfos/${appInfoId}/ageRatingDeclaration`]), 'the age rating declaration');
    const id = resourceId(json?.data?.id) ?? fail('could not read the age rating declaration');
    return { id, attributes: json.data.attributes ?? {} };
}

/** Screenshot checksums per display type, in display order. */
export function screenshotManifest(run: Runner, app: string, version: string, locale: string): string {
    const json = parseJson(
        run.read(['asc', 'screenshots', 'list', '--app', app, '--version', version, '--locale', locale, '--platform', 'IOS']),
        'the screenshot list',
    );
    const sets: any[] = Array.isArray(json?.sets) ? json.sets : [];
    if (sets.length === 0) fail(`No ${locale} screenshot sets on version ${version}`);
    const manifest: Record<string, string[]> = {};
    for (const row of sets) {
        const device = enumValue(row?.set?.attributes?.screenshotDisplayType);
        const shots: any[] = Array.isArray(row?.screenshots) ? row.screenshots : [];
        const checksums = shots.map((shot) => shot?.attributes?.sourceFileChecksum);
        if (!device || device in manifest || checksums.length === 0 || !checksums.every((c) => typeof c === 'string' && c)) {
            fail(`Cannot verify ${locale} screenshots on version ${version}`);
        }
        manifest[device] = checksums;
    }
    return JSON.stringify(Object.fromEntries(Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b))));
}

/** The build number attached to a version, or null. */
export function attachedBuild(run: Runner, versionId: string): string | null {
    const json = parseJson(run.read(['asc', 'api', 'GET', `/v1/appStoreVersions/${versionId}/build`]), 'the attached build');
    return buildNumber(json?.data?.attributes?.version);
}

function buildNumber(value: unknown): string | null {
    return typeof value === 'string' && /^[0-9]+(\.[0-9]+)*$/.test(value) ? value : null;
}

/** State of the latest review submission that carries this version, or null. */
export function reviewSubmissionState(run: Runner, app: string, versionId: string): string | null {
    const json = parseJson(
        run.read([
            'asc', 'api', 'GET', '/v1/reviewSubmissions',
            '--query', `filter[app]=${app}`, '--query', 'filter[platform]=IOS',
            '--query', 'include=appStoreVersionForReview',
            '--paginate',
        ]),
        'the review submissions',
    );
    const rows: any[] = Array.isArray(json?.data) ? json.data : [];
    const mine = rows.filter((row) => row?.relationships?.appStoreVersionForReview?.data?.id === versionId);
    // An unsubmitted draft has no submittedDate and is the newest.
    const time = (row: any) => (typeof row?.attributes?.submittedDate === 'string' ? Date.parse(row.attributes.submittedDate) : Infinity);
    mine.sort((a, b) => time(b) - time(a));
    return mine.length > 0 ? enumValue(mine[0].attributes?.state) : null;
}

export interface BuildRow {
    build: string;
    processingState: string | null;
}

export function listBuilds(run: Runner, app: string, version: string): BuildRow[] {
    const json = parseJson(
        run.read(['asc', 'builds', 'list', '--app', app, '--platform', 'IOS', '--version', version, '--processing-state', 'all', '--paginate']),
        'the build list',
    );
    const rows: any[] = Array.isArray(json?.data) ? json.data : [];
    return rows.flatMap((row) => {
        const build = buildNumber(row?.attributes?.version);
        return build ? [{ build, processingState: enumValue(row?.attributes?.processingState) }] : [];
    });
}
