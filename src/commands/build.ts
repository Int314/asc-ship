import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { nextBuildNumber, requireAscVersion } from '../asc.js';
import { fill } from '../config.js';
import { artifactDir, BUILD_PATTERN, type Context, productName, releaseTag } from '../context.js';
import { fail } from '../errors.js';
import { gitOutput, tagExists } from '../git.js';

export interface BuildResult {
    build: string;
    candidate: string;
}

/**
 * Archives and exports a release candidate from a clean main that matches origin/main, with
 * the next free build number. Uploads nothing.
 */
export function build(ctx: Context, version: string): BuildResult {
    const { config, run, root } = ctx;
    const ios = config.ios;
    // Before even asc --version: a rejected candidate must not contact App Store Connect.
    if (gitOutput(run, ['branch', '--show-current']) !== 'main') fail('build requires main');
    if (gitOutput(run, ['status', '--porcelain', '--untracked-files=all']) !== '') fail('working tree is not clean');
    if (gitOutput(run, ['rev-parse', 'HEAD']) !== gitOutput(run, ['rev-parse', 'refs/remotes/origin/main'])) {
        fail('HEAD differs from origin/main (fetch before running)');
    }
    if (marketingVersion(path.join(root, ios.versionFile)) !== version) fail('version differs from MARKETING_VERSION');
    for (const check of config.build?.checks ?? []) {
        const file = path.join(root, check.file);
        if (!existsSync(file)) fail(check.message);
        if (check.pattern !== undefined && !new RegExp(check.pattern, 'm').test(readFileSync(file, 'utf8'))) fail(check.message);
    }

    requireAscVersion(run);
    const build = nextBuildNumber(run, config.appId);
    if (!BUILD_PATTERN.test(build)) fail('ASC returned an invalid build number');
    if (tagExists(run, releaseTag(version, build))) fail('release tag already exists');
    const dir = artifactDir(ctx, version, build);
    if (existsSync(dir)) fail(`artifact directory already exists: ${dir}`);
    run.local(['mkdir', '-p', dir], () => mkdirSync(dir, { recursive: true }));
    const candidate = path.join(dir, 'candidate.md');
    run.local(['write', candidate], () => writeFileSync(candidate, candidateText(ctx, version, build)));

    if (ios.xcodegen !== undefined) run.write(['xcodegen', 'generate'], { cwd: path.join(root, ios.xcodegen) });
    const values = { root, artifacts: dir, version, build };
    for (const step of config.build?.preArchive ?? []) run.write(fill(step, values));

    const name = productName(config);
    const archive = path.join(dir, `${name}.xcarchive`);
    const container = ios.workspace ? ['-workspace', path.join(root, ios.workspace)] : ['-project', path.join(root, ios.project!)];
    run.write([
        'xcodebuild', ...container, '-scheme', ios.scheme, '-configuration', 'Release', '-destination', 'generic/platform=iOS',
        '-skipPackagePluginValidation', '-skipMacroValidation', '-derivedDataPath', path.join(dir, 'derived'),
        '-archivePath', archive, `CURRENT_PROJECT_VERSION=${build}`, ...(ios.buildSettings ?? []), 'archive',
    ]);
    run.write([
        'xcodebuild', '-exportArchive', '-archivePath', archive, '-exportPath', path.join(dir, 'export'),
        '-skipPackagePluginValidation', '-skipMacroValidation', '-exportOptionsPlist', path.join(root, ios.exportOptions),
    ]);
    // DerivedData of one build is several GB; upload needs only the archive (dSYMs) and the export.
    run.write(['rm', '-rf', path.join(dir, 'derived')]);
    return { build, candidate };
}

/** MARKETING_VERSION from a project.yml (`KEY: value`) or an xcconfig (`KEY = value`). */
function marketingVersion(file: string): string | null {
    let text: string;
    try {
        text = readFileSync(file, 'utf8');
    } catch {
        return null;
    }
    return /^[ \t]*MARKETING_VERSION[ \t]*[:=][ \t]*"?([0-9.]+)"?[ \t]*$/m.exec(text)?.[1] ?? null;
}

function candidateText(ctx: Context, version: string, build: string): string {
    const { run } = ctx;
    const previous = run.capture(['git', 'describe', '--tags', '--match', 'ios/v*', '--abbrev=0', 'HEAD']);
    const tag = previous.status === 0 ? previous.stdout.trim() : '';
    let text = `# Release candidate\n\nCommit: ${gitOutput(run, ['rev-parse', 'HEAD'])}\nVersion: ${version}\nBuild: ${build}\n\n`;
    if (tag) {
        text += `Commits since ${tag}:\n\n${run.read(['git', 'log', '--format=%h %s', `${tag}..HEAD`])}`;
    } else {
        text += `No previous iOS tag; showing the latest 50 commits.\n\n${run.read(['git', 'log', '-50', '--format=%h %s'])}`;
    }
    return text;
}
