import path from 'node:path';
import type { Config } from './config.js';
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
