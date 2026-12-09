import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod';
import { defaultConfigFile, openApp } from './app.js';
import { listBuilds, requireAscVersion } from './asc.js';
import { build } from './commands/build.js';
import { check } from './commands/check.js';
import { notes } from './commands/notes.js';
import { prepare, RELEASE_TYPES } from './commands/prepare.js';
import { status } from './commands/status.js';
import { submit } from './commands/submit.js';
import { upload } from './commands/upload.js';
import type { Context } from './context.js';
import { fail, ReleaseError } from './errors.js';
import { shellQuote } from './exec.js';
import { text } from './text.js';

/**
 * A read-only MCP server over stdio. Apps are fixed on the command line (name=absolute path);
 * tools take an app name, never a path. Nothing here writes: `plan` runs a forced dry-run and
 * hands back the command for a person to run. Results hold only enumerated states, booleans,
 * numbers, build numbers and command lines; nothing is logged.
 */
export function serveMcp(args: string[]): void {
    const apps = parseApps(args);
    // Fail at startup on a broken config instead of on the first call.
    for (const root of apps.values()) open(root, false, []);
    const names = [...apps.keys()] as [string, ...string[]];

    const server = new McpServer({ name: 'asc-ship', version: '0.1.0' });
    const app = z.enum(names).describe('App name, as configured when the server was started');
    const version = z.string().regex(/^[0-9]+\.[0-9]+(\.[0-9]+)?$/).describe('App Store version, e.g. 1.2 or 1.2.3');
    const buildNumber = z.string().regex(/^[1-9][0-9]*$/).describe('Build number');
    const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: true };
    const result = (value: object) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }], structuredContent: value as Record<string, unknown> });

    server.registerTool(
        'review_status',
        {
            title: 'Review status',
            description: 'State of an App Store version: appStoreState, release type, attached build and the latest review submission state.',
            inputSchema: z.object({ app, version }),
            annotations: readOnly,
        },
        async (input) => guarded(() => result(status(open(apps.get(input.app)!, false, []), input.version))),
    );
    server.registerTool(
        'preflight',
        {
            title: 'Submission preflight',
            description:
                'Runs the checks submit depends on without submitting: release tag, review information, demo account password present, demo account sign-in, asc validate. Reports pass/fail only.',
            inputSchema: z.object({ app, version, build: buildNumber }),
            annotations: readOnly,
        },
        async (input) => guarded(() => result(check(open(apps.get(input.app)!, false, []), input.version, input.build))),
    );
    server.registerTool(
        'list_builds',
        {
            title: 'List builds',
            description: 'Builds uploaded for an App Store version, with their processing state.',
            inputSchema: z.object({ app, version }),
            annotations: readOnly,
        },
        async (input) =>
            guarded(() => {
                const ctx = open(apps.get(input.app)!, false, []);
                requireAscVersion(ctx.run);
                return result({ version: input.version, builds: listBuilds(ctx.run, ctx.config.appId, input.version) });
            }),
    );
    const note = z.string().max(20000);
    server.registerTool(
        'plan',
        {
            title: 'Plan a release step',
            description:
                'Dry-runs a release step and returns the command a person should run, plus the commands it would execute. Never changes anything. Text inputs (changes, whatsNew, testNotes) are validated as the files would be; the returned command names the files to save them to.',
            inputSchema: z.object({
                app,
                step: z.enum(['prepare', 'build', 'upload', 'submit', 'notes']),
                version,
                build: buildNumber.optional().describe('Required for upload and submit'),
                releaseType: z.enum(RELEASE_TYPES).optional().describe('prepare only'),
                earliestReleaseDate: z.string().regex(/^[0-9T:+\-.Z]+$/).optional().describe('prepare only, with SCHEDULED'),
                changes: note.optional().describe('WHAT CHANGED lines (prepare, notes)'),
                whatsNew: z.record(z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/), note).optional().describe("What's New per locale (prepare)"),
                testNotes: note.optional().describe('What to Test (upload)'),
            }),
            annotations: readOnly,
        },
        async (input) =>
            guarded(() => {
                const steps: string[] = [];
                const ctx = open(apps.get(input.app)!, true, steps);
                const { command, files } = humanCommand(ctx, input);
                const need = (value: string | undefined, what: string) => value ?? fail(`${input.step} requires ${what}`);
                switch (input.step) {
                    case 'prepare':
                        prepare(ctx, {
                            version: input.version,
                            releaseType: input.releaseType,
                            earliestReleaseDate: input.earliestReleaseDate,
                            changes: text(need(input.changes, 'changes')),
                            whatsNew: Object.entries(input.whatsNew ?? {}).map(([locale, value]) => ({ locale, input: text(value) })),
                        });
                        break;
                    case 'build':
                        build(ctx, input.version);
                        break;
                    case 'upload':
                        upload(ctx, input.version, need(input.build, 'build'), text(need(input.testNotes, 'testNotes')));
                        break;
                    case 'submit':
                        submit(ctx, input.version, need(input.build, 'build'));
                        break;
                    case 'notes':
                        notes(ctx, input.version, text(need(input.changes, 'changes')));
                        break;
                }
                return result({ command, files, steps });
            }),
    );

    void server.connect(new StdioServerTransport());
}

function parseApps(args: string[]): Map<string, string> {
    const apps = new Map<string, string>();
    for (let i = 0; i < args.length; i += 2) {
        const value = args[i + 1];
        if (args[i] !== '--app' || value === undefined) fail('usage: asc-ship mcp --app <name>=<absolute path>...');
        const match = /^([A-Za-z0-9._-]+)=(.+)$/.exec(value) ?? fail('--app must be <name>=<absolute path>');
        const [, name, root] = match as unknown as [string, string, string];
        if (!path.isAbsolute(root)) fail(`--app ${name}: the path must be absolute`);
        if (apps.has(name)) fail(`--app ${name} is given more than once`);
        apps.set(name, path.normalize(root));
    }
    if (apps.size === 0) fail('mcp requires at least one --app <name>=<absolute path>');
    return apps;
}

function open(root: string, dryRun: boolean, steps: string[]): Context {
    // stdout carries the protocol: no child process may write to it, and nothing is logged.
    return openApp(defaultConfigFile(root), {
        dryRun,
        echo: (line) => steps.push(line.replace(/^\+ /, '')),
        info: () => {},
        passthrough: 'ignore',
        childStderr: 'ignore',
    });
}

/** Expected failures carry our own messages; anything else is reported without detail. */
function guarded<T>(body: () => T): T {
    try {
        return body();
    } catch (error) {
        if (error instanceof ReleaseError) throw new Error(error.message);
        throw new Error('internal error');
    }
}

interface PlanInput {
    step: string;
    version: string;
    build?: string | undefined;
    releaseType?: string | undefined;
    earliestReleaseDate?: string | undefined;
    whatsNew?: Record<string, string> | undefined;
}

/** The command for a person, run from the app repository, with the files it reads. */
function humanCommand(ctx: Context, input: PlanInput): { command: string; files: string[] } {
    const dir = `tmp/release/input-${input.version}`;
    const files: string[] = [];
    const save = (name: string) => {
        files.push(`${dir}/${name}`);
        return `${dir}/${name}`;
    };
    const args: string[] = [input.step, input.version];
    switch (input.step) {
        case 'prepare':
            args.push('--release-type', input.releaseType ?? 'MANUAL', '--changes', save('changes.txt'));
            for (const locale of ctx.config.locales) args.push('--whats-new', `${locale}=${save(`whats-new-${locale}.txt`)}`);
            if (input.earliestReleaseDate) args.push('--earliest-release-date', input.earliestReleaseDate);
            break;
        case 'upload':
            args.push(input.build ?? '<build>', '--test-notes', save('test-notes.txt'));
            break;
        case 'submit':
            args.push(input.build ?? '<build>');
            break;
        case 'notes':
            args.push('--changes', save('changes.txt'));
            break;
    }
    const command = [...(ctx.config.releaseCommand ?? ['asc-ship']), ...args].map(shellQuote).join(' ');
    return { command: `cd ${shellQuote(ctx.root)} && ${command}`, files };
}
