#!/usr/bin/env node
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { defaultConfigFile, openApp, workingDirectory } from './app.js';
import { build } from './commands/build.js';
import { check, formatCheck } from './commands/check.js';
import { notes } from './commands/notes.js';
import { prepare, type PrepareInput } from './commands/prepare.js';
import { formatStatus, status } from './commands/status.js';
import { submit } from './commands/submit.js';
import { upload } from './commands/upload.js';
import { BUILD_PATTERN, type Context, VERSION_PATTERN } from './context.js';
import { fail, ReleaseError } from './errors.js';
import { shellQuote } from './exec.js';
import { serveMcp } from './mcp.js';
import type { TextInput } from './text.js';

const USAGE = `Usage: asc-ship [--config <file>] [--dry-run] prepare <version> --release-type MANUAL|AFTER_APPROVAL|SCHEDULED --changes <file> --whats-new <locale>=<file>... [--earliest-release-date <ISO8601>]
       asc-ship [--config <file>] [--dry-run] build <version>
       asc-ship [--config <file>] [--dry-run] upload <version> <build> --test-notes <file>
       asc-ship [--config <file>] [--dry-run] submit <version> <build>
       asc-ship [--config <file>] [--dry-run] notes <version> --changes <file>
       asc-ship [--config <file>] status <version> [--json]
       asc-ship [--config <file>] check <version> <build> [--json]
       asc-ship mcp --app <name>=<absolute path to the app repository>...`;

/** A file argument, checked when the subcommand gets to it. */
function file(name: string | undefined, missing: string, nonEmpty = false): TextInput {
    return {
        read() {
            try {
                const stat = statSync(name ?? '');
                if (!stat.isFile() || (nonEmpty && stat.size === 0)) fail(missing);
                return readFileSync(name!, 'utf8');
            } catch (error) {
                if (error instanceof ReleaseError) throw error;
                return fail(missing);
            }
        },
    };
}

const changesFile = (name: string | undefined) => file(name, '--changes must be a nonempty file', true);

function parsePrepare(version: string, args: string[]): PrepareInput {
    const input: PrepareInput = { version, releaseType: undefined, earliestReleaseDate: undefined, changes: changesFile(undefined), whatsNew: [] };
    for (let i = 0; i < args.length; i += 2) {
        const [option, value] = [args[i]!, args[i + 1]];
        if (value === undefined) fail('option value is required');
        switch (option) {
            case '--release-type':
                input.releaseType = value;
                break;
            case '--changes':
                input.changes = changesFile(value);
                break;
            case '--earliest-release-date':
                input.earliestReleaseDate = value;
                break;
            case '--whats-new': {
                const equals = value.indexOf('=');
                const locale = equals > 0 ? value.slice(0, equals) : null;
                input.whatsNew.push({ locale, input: file(value.slice(equals + 1), `--whats-new ${locale}=<file> must be an existing file`) });
                break;
            }
            default:
                fail(`unknown option: ${option}`);
        }
    }
    return input;
}

function buildNumber(args: string[], missing: string): string {
    const build = args[0] ?? fail(missing);
    if (!BUILD_PATTERN.test(build)) fail('invalid build number');
    return build;
}

function main(argv: string[]): number {
    let dryRun = false;
    let json = false;
    let configFile: string | undefined;
    const args: string[] = [];
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]!;
        if (arg === '--dry-run') dryRun = true;
        else if (arg === '--json') json = true;
        else if (arg === '--config' && args.length === 0) configFile = argv[++i] ?? fail('option value is required');
        else args.push(arg);
    }
    if (args.length === 0) {
        console.error(USAGE);
        return 1;
    }
    if (args[0] === '--help') {
        console.log(USAGE);
        return 0;
    }
    if (args[0] === 'mcp') {
        if (dryRun || json || configFile) fail('mcp takes only --app options');
        serveMcp(args.slice(1));
        return -1;
    }
    if (args.length < 2) fail('subcommand and version are required');
    const [command, version, ...rest] = args as [string, string, ...string[]];
    if (!VERSION_PATTERN.test(version)) fail('invalid version');
    if (json && command !== 'status' && command !== 'check') fail('--json is only for status and check');
    if ((command === 'status' || command === 'check') && dryRun) fail(`${command} only reads; --dry-run does not apply`);

    const cwd = workingDirectory();
    const ctx: Context = openApp(configFile ? path.resolve(cwd, configFile) : defaultConfigFile(cwd), {
        dryRun,
        echo: (line) => console.error(line),
        info: (line) => console.error(line),
        // status and check print their own result; asc output must not mix into --json.
        passthrough: command === 'status' || command === 'check' ? 'ignore' : 'inherit',
        childStderr: 'inherit',
    });

    switch (command) {
        case 'prepare':
            prepare(ctx, parsePrepare(version, rest));
            return 0;
        case 'build': {
            if (rest.length > 0) fail('unknown build arguments');
            const result = build(ctx, version);
            const next = [...(ctx.config.releaseCommand ?? ['asc-ship']), 'upload', version, result.build].map(shellQuote).join(' ');
            console.log(`Candidate: ${result.candidate}; upload with: ${next}`);
            return 0;
        }
        case 'upload': {
            const build = buildNumber(rest, 'upload requires a build number');
            if (rest.length < 2) fail('upload requires --test-notes');
            if (rest.length !== 3 || rest[1] !== '--test-notes') fail('unknown upload arguments');
            upload(ctx, version, build, file(rest[2], '--test-notes must be an existing file'));
            return 0;
        }
        case 'submit':
            if (rest.length !== 1) fail('submit requires a build number');
            submit(ctx, version, buildNumber(rest, 'submit requires a build number'));
            return 0;
        case 'notes':
            if (rest.length !== 2 || rest[0] !== '--changes') fail('notes requires --changes <file>');
            notes(ctx, version, changesFile(rest[1]));
            return 0;
        case 'status': {
            if (rest.length > 0) fail('unknown status arguments');
            const result = status(ctx, version);
            console.log(json ? JSON.stringify(result) : formatStatus(result));
            return 0;
        }
        case 'check': {
            if (rest.length !== 1) fail('check requires a build number');
            const result = check(ctx, version, buildNumber(rest, 'check requires a build number'));
            console.log(json ? JSON.stringify(result) : formatCheck(result));
            return result.ok ? 0 : 1;
        }
        default:
            console.error(USAGE);
            return fail(`unknown subcommand: ${command}`);
    }
}

try {
    const code = main(process.argv.slice(2));
    if (code >= 0) process.exitCode = code;
} catch (error) {
    if (error instanceof ReleaseError) {
        console.error(`release: ${error.message}`);
        process.exitCode = error.exitCode;
    } else {
        // Unexpected errors are reported without detail: messages from parsers can quote input.
        console.error(`release: internal error (${error instanceof Error ? error.name : 'unknown'})`);
        process.exitCode = 70;
    }
}
