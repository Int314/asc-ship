import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
    ageRatingDeclaration,
    editableAppInfoId,
    findVersion,
    listVersions,
    requireAscVersion,
    reviewDetail,
    screenshotManifest,
    type VersionRow,
} from '../asc.js';
import { fill } from '../config.js';
import { readRepoFile, readReviewNotes, type Context } from '../context.js';
import { fail, ReleaseError } from '../errors.js';
import { body, changes as checkChanges, checkForbidden, replaceChangesSection, reviewDetailBody, type TextInput } from '../text.js';

export const RELEASE_TYPES = ['MANUAL', 'AFTER_APPROVAL', 'SCHEDULED'] as const;

export interface PrepareInput {
    version: string;
    releaseType: string | undefined;
    earliestReleaseDate: string | undefined;
    changes: TextInput;
    /** `locale` is null when the option was not written as locale=file. */
    whatsNew: Array<{ locale: string | null; input: TextInput }>;
}

/**
 * Creates (or reuses) the App Store version, writes What's New, the listing (through the
 * app's hooks), screenshots, the age rating answers and the review notes. Never submits.
 */
export function prepare(ctx: Context, input: PrepareInput): void {
    const { config, run, root } = ctx;
    const { version } = input;
    const app = config.appId;
    const options = config.prepare ?? {};

    // Everything that can be checked without App Store Connect comes first.
    checkReleaseType(input.releaseType, input.earliestReleaseDate);
    const changesText = checkChanges(input.changes.read());
    const whatsNew = readWhatsNew(config.locales, input.whatsNew);
    for (const rule of options.forbiddenText ?? []) {
        const texts: Array<[string, string]> = [];
        if (rule.whatsNew) for (const [locale, value] of whatsNew) texts.push([`--whats-new ${locale}`, value]);
        for (const file of rule.files ?? []) texts.push([file, readRepoFile(root, file)]);
        checkForbidden(rule, texts);
    }
    const baseNotes = readReviewNotes(ctx);
    // Too-long notes stop here, before any App Store Connect call.
    if (baseNotes !== null) replaceChangesSection(baseNotes, version, changesText);

    requireAscVersion(run);
    const versions = listVersions(run, app);
    const source = previousVersion(versions, version);
    const targets = versions.filter((row) => row.versionString === version);
    if (targets.length > 1) fail(`More than one iOS version ${version}`);
    const target = targets[0];
    // App Store Connect can only delete a first version, so a prepare that stopped halfway is
    // finished on the version it created. Anything past PREPARE_FOR_SUBMISSION is left alone.
    if (target && (target.state !== 'PREPARE_FOR_SUBMISSION' || !target.id)) {
        fail(`version ${version} already exists in ${target.state ?? 'an unknown state'}`);
    }

    // The review information (demo account included) is copied from the previous version. It
    // stays in memory and reaches asc on stdin; write responses echo it, so they are dropped.
    const sourceDetail = reviewDetail(run, source.id!);
    // Build the body once now so that bad notes stop before any write.
    reviewDetailBody(sourceDetail, version, changesText, { versionId: 'NEW_VERSION_ID' }, baseNotes);
    const screenshots = options.screenshots;
    const inherited = (screenshots?.keepInherited ?? []).map((locale) => ({
        locale,
        manifest: screenshotManifest(run, app, source.versionString, locale),
    }));

    const metadataDir = path.join(root, 'tmp', 'release', `prepare-${version}`);
    if (existsSync(metadataDir)) run.local(['rm', '-rf', metadataDir], () => rmSync(metadataDir, { recursive: true, force: true }));
    run.local(['mkdir', '-p', metadataDir], () => mkdirSync(metadataDir, { recursive: true }));
    for (const [locale, value] of whatsNew) {
        const file = path.join(metadataDir, 'version', version, `${locale}.json`);
        run.local(['write', file], () => {
            mkdirSync(path.dirname(file), { recursive: true });
            writeFileSync(file, `${JSON.stringify({ whatsNew: value }, null, 2)}\n`);
        });
    }
    const runHook = (hook: string[] | undefined) => {
        if (!hook) return;
        run.write(fill(hook, { root, version, metadataDir }), {
            env: {
                ASC_SHIP_ROOT: root,
                ASC_SHIP_APP_ID: app,
                ASC_SHIP_VERSION: version,
                ASC_SHIP_METADATA_DIR: metadataDir,
                ASC_SHIP_WHATS_NEW: JSON.stringify(Object.fromEntries(whatsNew)),
            },
        });
    };
    runHook(options.hooks?.beforeCreate);
    const shotDirs = Object.entries(screenshots?.locales ?? {}).map(([locale, dir]) => [locale, path.join(root, dir)] as const);
    for (const [, dir] of shotDirs) {
        run.write(['asc', 'screenshots', 'validate', '--path', dir, '--device-type', screenshots!.deviceType], { discardStdout: true });
    }

    const copyright = config.copyright ? ['--copyright', config.copyright] : [];
    const date = input.earliestReleaseDate ? ['--earliest-release-date', input.earliestReleaseDate] : [];
    if (target) {
        run.info(`release: iOS version ${version} already exists (${target.id}); updating it instead of creating`);
        run.write(['asc', 'versions', 'update', '--version-id', target.id!, '--release-type', input.releaseType!, ...copyright, ...date], {
            discardStdout: true,
        });
    } else {
        const copyFields = options.copyFields ?? ['promotionalText'];
        const copy = copyFields.length > 0 ? ['--copy-metadata-from', source.versionString, '--copy-fields', copyFields.join(',')] : [];
        run.write(['asc', 'versions', 'create', '--app', app, '--platform', 'IOS', '--version', version, '--release-type', input.releaseType!, ...copyright, ...copy, ...date]);
    }
    if (!run.dryRun) {
        for (const { locale, manifest } of inherited) {
            let current: string;
            try {
                current = screenshotManifest(run, app, version, locale);
            } catch (error) {
                if (error instanceof ReleaseError) fail(`could not verify inherited ${locale} screenshots`);
                throw error;
            }
            if (current !== manifest) fail(`${locale} screenshots differ from the previous version`);
        }
    }
    updateAgeRating(ctx, options.ageRating);
    runHook(options.hooks?.afterCreate);
    for (const [locale, dir] of shotDirs) {
        run.write(
            ['asc', 'screenshots', 'upload', '--app', app, '--version', version, '--locale', locale, '--path', dir, '--device-type', screenshots!.deviceType, '--replace', '--confirm'],
            { discardStdout: true },
        );
    }
    run.write(['asc', 'metadata', 'apply', '--app', app, '--platform', 'IOS', '--version', version, '--dir', metadataDir, '--include', 'localizations']);
    runHook(options.hooks?.afterApply);

    let existingId: string | null = null;
    let request = reviewDetailBody(sourceDetail, version, changesText, { versionId: 'NEW_VERSION_ID' }, baseNotes);
    if (!run.dryRun) {
        const created = findVersion(run, app, version) ?? fail(`version ${version} is missing after it was created`);
        existingId = reviewDetail(run, created.id!)?.id ?? null;
        request = reviewDetailBody(sourceDetail, version, changesText, existingId ? { existingId } : { versionId: created.id! }, baseNotes);
    }
    const write = existingId
        ? ['asc', 'api', 'PATCH', `/v1/appStoreReviewDetails/${existingId}`, '--confirm', '--body-file', '-']
        : ['asc', 'api', 'POST', '/v1/appStoreReviewDetails', '--confirm', '--body-file', '-'];
    run.write(write, { input: request, discardStdout: true });
}

function checkReleaseType(releaseType: string | undefined, date: string | undefined): void {
    switch (releaseType) {
        case 'MANUAL':
        case 'AFTER_APPROVAL':
            if (date) fail('date requires SCHEDULED');
            return;
        case 'SCHEDULED':
            if (!date) fail('SCHEDULED requires --earliest-release-date');
            return;
        default:
            fail(`--release-type is required: ${RELEASE_TYPES.join(', ')}`);
    }
}

function readWhatsNew(locales: string[], entries: PrepareInput['whatsNew']): Map<string, string> {
    const bodies = new Map<string, string>();
    for (const { locale, input } of entries) {
        if (locale === null) fail('--whats-new must be <locale>=<file>');
        if (!locales.includes(locale)) fail(`--whats-new locale ${locale} is not one of: ${locales.join(', ')}`);
        if (bodies.has(locale)) fail(`--whats-new ${locale} is given more than once`);
        bodies.set(locale, body(input.read(), "What's New", ` (${locale})`));
    }
    const missing = locales.filter((locale) => !bodies.has(locale));
    if (missing.length > 0) fail(`missing ${missing.map((locale) => `--whats-new ${locale}=<file>`).join(', ')}`);
    // Configured order, not argument order.
    return new Map(locales.map((locale) => [locale, bodies.get(locale)!]));
}

function previousVersion(versions: VersionRow[], version: string): VersionRow & { id: string } {
    const key = (value: string) => {
        const parts = value.split('.').map(Number);
        return parts.every(Number.isInteger) ? [...parts, 0, 0].slice(0, 3) : null;
    };
    const compare = (a: number[], b: number[]) => a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!;
    const target = key(version)!;
    let best: { row: VersionRow; key: number[] } | null = null;
    for (const row of versions) {
        const k = key(row.versionString);
        if (k && compare(k, target) < 0 && (!best || compare(k, best.key) > 0)) best = { row, key: k };
    }
    if (!best) fail('No preceding iOS version to copy');
    if (!best.row.id) fail('could not read the version list');
    return best.row as VersionRow & { id: string };
}

/** Sets the configured age rating answers on the editable app info, when any differs. */
function updateAgeRating(ctx: Context, answers: Record<string, unknown> | undefined): void {
    if (!answers) return;
    const { run } = ctx;
    let id = 'NEW_AGE_RATING_DECLARATION_ID';
    if (!run.dryRun) {
        const declaration = ageRatingDeclaration(run, editableAppInfoId(run, ctx.config.appId));
        if (Object.entries(answers).every(([key, value]) => declaration.attributes[key] === value)) return;
        id = declaration.id;
    }
    const request = JSON.stringify({ data: { type: 'ageRatingDeclarations', id, attributes: answers } });
    run.write(['asc', 'api', 'PATCH', `/v1/ageRatingDeclarations/${id}`, '--confirm', '--body', request], { discardStdout: true });
}
