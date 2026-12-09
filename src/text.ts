import { fail } from './errors.js';
import type { ReviewDetail } from './asc.js';

/** Text handed to a subcommand: read lazily so that validation keeps its order. */
export interface TextInput {
    read(): string;
}

export const text = (value: string): TextInput => ({ read: () => value });

const MAX_BODY = 4000;

export function codePoints(value: string): number {
    return [...value].length;
}

/** What's New and What to Test: trimmed, nonblank, at most 4000 characters. */
export function body(value: string, label: string, suffix = ''): string {
    const trimmed = value.trim();
    if (!trimmed) fail(`${label} must not be blank${suffix}`);
    if (codePoints(trimmed) > MAX_BODY) fail(`${label} exceeds ${MAX_BODY} characters${suffix}`);
    return trimmed;
}

/** Python's str.splitlines(): no empty last element for a trailing line break. */
function splitLines(value: string): string[] {
    const lines = value.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/);
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    return lines;
}

/** The WHAT CHANGED section body: one change per line, no blank lines. */
export function changes(value: string): string {
    const lines = splitLines(value);
    if (lines.length === 0 || lines.some((line) => !line.trim())) fail('Changes must not contain blank lines');
    return value;
}

// A heading line, optionally numbered "1) ". Lookarounds instead of the m flag: JavaScript's
// multiline anchors also break at \r, the section format only breaks at \n.
const HEADING = /(?<![^\n])(1\) )?WHAT CHANGED IN [0-9]+\.[0-9]+(?:\.[0-9]+)?[^\S\n]*\r?(?![^\n])/g;
const SECTION_END = /\r?\n[^\S\n]*(?:\n|$)/;

/**
 * Review notes with the WHAT CHANGED IN x.y.z section replaced by `changesText`. The section
 * runs to the first blank line; everything around it is kept byte for byte. Notes without the
 * section (a first update) get it at the top.
 */
export function replaceChangesSection(notes: string, version: string, changesText: string): string {
    const bodyText = changesText.trim();
    if (!bodyText) fail('Changes must not be blank');
    const matches = [...notes.matchAll(HEADING)];
    if (matches.length > 1) fail('Expected at most one WHAT CHANGED IN x.y.z section');
    const match = matches[0];
    let result: string;
    if (match) {
        const start = match.index;
        const headingEnd = start + match[0].length;
        const end = SECTION_END.exec(notes.slice(headingEnd));
        const stop = end ? headingEnd + end.index : notes.length;
        result = `${notes.slice(0, start)}${match[1] ?? ''}WHAT CHANGED IN ${version}\n${bodyText}${notes.slice(stop)}`;
    } else {
        result = `WHAT CHANGED IN ${version}\n${bodyText}\n\n${notes}`;
    }
    if (codePoints(result) > MAX_BODY) fail(`Review notes exceed ${MAX_BODY} characters`);
    return result;
}

/**
 * The request body that writes `source`'s review information (demo account included) with a
 * new WHAT CHANGED section, either onto an existing review detail or as a new one.
 * `baseNotes` replaces the source's notes text (the rest of the source is kept); null keeps it.
 * The result holds secrets: send it only on stdin.
 */
export function reviewDetailBody(
    source: ReviewDetail | null,
    version: string,
    changesText: string,
    target: { existingId: string } | { versionId: string },
    baseNotes: string | null,
): string {
    if (!source) fail('The previous version has no review information');
    const notes = baseNotes ?? (typeof source.attributes.notes === 'string' ? source.attributes.notes : '');
    const attributes = { ...source.attributes, notes: replaceChangesSection(notes, version, changesText) };
    const data: Record<string, unknown> = { type: 'appStoreReviewDetails', attributes };
    if ('existingId' in target) data.id = target.existingId;
    else data.relationships = { appStoreVersion: { data: { type: 'appStoreVersions', id: target.versionId } } };
    return JSON.stringify({ data });
}

export interface ForbiddenRule {
    pattern: string;
    flags?: string | undefined;
    message: string;
}

/** Fails with `message: label, label` when any labelled text matches the rule. */
export function checkForbidden(rule: ForbiddenRule, texts: Array<[label: string, value: string]>): void {
    const pattern = new RegExp(rule.pattern, rule.flags ?? '');
    const hits = texts.filter(([, value]) => pattern.test(value)).map(([label]) => label);
    if (hits.length > 0) fail(`${rule.message}: ${hits.join(', ')}`);
}
