import { findVersion, requireAscVersion, reviewDetail } from '../asc.js';
import { readReviewNotes, type Context } from '../context.js';
import { fail } from '../errors.js';
import { changes as checkChanges, reviewDetailBody, type TextInput } from '../text.js';

/**
 * Replaces the WHAT CHANGED section of the review notes of an existing version (after a
 * rejection, for example). The rest of the review information is written back unchanged and
 * only on stdin; the response, which echoes it, is dropped.
 */
export function notes(ctx: Context, version: string, changes: TextInput): void {
    const { config, run } = ctx;
    const changesText = checkChanges(changes.read());
    const baseNotes = readReviewNotes(ctx);
    requireAscVersion(run);
    const row = findVersion(run, config.appId, version) ?? fail(`version ${version} does not exist`);
    const detail = reviewDetail(run, row.id!) ?? fail('the version has no review information');
    const request = reviewDetailBody(detail, version, changesText, { existingId: detail.id }, baseNotes);
    run.write(['asc', 'api', 'PATCH', `/v1/appStoreReviewDetails/${detail.id}`, '--confirm', '--body-file', '-'], { input: request, discardStdout: true });
}
