import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Config } from './config.js';
import { fail } from './errors.js';
import type { Runner } from './exec.js';

export interface Context {
    config: Config;
    /** Absolute path of the app repository (the directory holding the config). */
    root: string;
    run: Runner;
}

export const VERSION_PATTERN = /^[0-9]+\.[0-9]+(\.[0-9]+)?$/;
export const BUILD_PATTERN = /^[1-9][0-9]*$/;

export function releaseTag(version: string, build: string): string {
    return `ios/v${version}-${build}`;
}

export function artifactDir(ctx: Context, version: string, build: string): string {
    return path.join(ctx.root, 'tmp', 'release', `${version}-${build}`);
}

export function productName(config: Config): string {
    return config.ios.productName ?? config.name;
}

export function readRepoFile(root: string, file: string): string {
    try {
        return readFileSync(path.join(root, file), 'utf8');
    } catch {
        return fail(`file not found: ${file}`);
    }
}

/** The configured `reviewNotes` file (trailing whitespace trimmed), or null when none is configured. */
export function readReviewNotes(ctx: Context): string | null {
    const file = ctx.config.reviewNotes;
    if (!file) return null;
    const notes = readRepoFile(ctx.root, file).trimEnd();
    if (!notes.trim()) fail(`review notes file is blank: ${file}`);
    return notes;
}
