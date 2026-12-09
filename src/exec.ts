import { spawnSync, type StdioOptions } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import path from 'node:path';
import { ReleaseError } from './errors.js';

/**
 * The only place that starts external commands.
 *
 * Reads always run. Writes are echoed as `+ cmd` (bash `printf %q` quoting, so the
 * line can be pasted into a shell) and skipped in dry-run. Data passed on stdin is
 * never part of the echo: that is how secrets reach commands.
 */
export interface RunnerOptions {
    dryRun: boolean;
    /** Receives every `+ cmd` line. */
    echo: (line: string) => void;
    /** Receives progress messages and warnings meant for a human. */
    info: (line: string) => void;
    /** Where the stdout of commands that are not captured goes. */
    passthrough: 'inherit' | 'stderr' | 'ignore';
    /** Whether external commands may write to our stderr. */
    childStderr: 'inherit' | 'ignore';
    env: NodeJS.ProcessEnv;
    /** Where commands run unless they say otherwise: the app repository. */
    cwd: string;
}

export interface CommandOptions {
    cwd?: string;
    /** Sent on stdin; never echoed. */
    input?: string;
    env?: Record<string, string>;
    /** Drop the command's stderr. */
    quiet?: boolean;
}

export interface WriteOptions extends CommandOptions {
    /** Drop the command's stdout (write responses can echo secrets back). */
    discardStdout?: boolean;
    /** Return the exit status instead of failing. */
    allowFailure?: boolean;
}

const MAX_BUFFER = 256 * 1024 * 1024;

export class Runner {
    constructor(private readonly options: RunnerOptions) {}

    get dryRun(): boolean {
        return this.options.dryRun;
    }

    get env(): NodeJS.ProcessEnv {
        return this.options.env;
    }

    info(line: string): void {
        this.options.info(line);
    }

    /** Runs a read-only command and returns its stdout. Fails on a non-zero exit. */
    read(argv: string[], options: CommandOptions = {}): string {
        const result = this.capture(argv, options);
        if (result.status !== 0) throw commandFailed(argv, result.status);
        return result.stdout;
    }

    /** Runs a read-only command and returns its exit status and stdout without failing. */
    capture(argv: string[], options: CommandOptions = {}): { status: number | null; stdout: string } {
        const result = spawnSync(argv[0]!, argv.slice(1), {
            cwd: options.cwd ?? this.options.cwd,
            env: this.envFor(options),
            input: options.input,
            stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', options.quiet ? 'ignore' : this.options.childStderr],
            encoding: 'utf8',
            maxBuffer: MAX_BUFFER,
        });
        return { status: result.error ? null : result.status, stdout: result.stdout ?? '' };
    }

    /** Runs a read-only command whose output is for a human (or discarded). Returns its exit status. */
    show(argv: string[], options: CommandOptions = {}): number | null {
        return this.spawn(argv, options, false);
    }

    /** Runs a command that changes something locally or remotely. */
    write(argv: string[], options: WriteOptions = {}): number {
        this.options.echo(formatCommand(argv, options.cwd));
        if (this.options.dryRun) return 0;
        const status = this.spawn(argv, options, options.discardStdout ?? false);
        if (status === 0) return 0;
        if (options.allowFailure) return status ?? 1;
        throw commandFailed(argv, status);
    }

    /** A local write done in-process; `label` is what a shell user would type. */
    local(label: string[], action: () => void): void {
        this.options.echo(formatCommand(label));
        if (!this.options.dryRun) action();
    }

    /** A note in the command echo that is not itself a command. */
    note(text: string): void {
        this.options.echo(`+ ${text}`);
    }

    /** `command -v`: whether a program can be started. */
    available(program: string): boolean {
        const candidates = program.includes('/')
            ? [program]
            : (this.options.env.PATH ?? '').split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, program));
        return candidates.some((file) => {
            try {
                accessSync(file, constants.X_OK);
                return true;
            } catch {
                return false;
            }
        });
    }

    private spawn(argv: string[], options: CommandOptions, discardStdout: boolean): number | null {
        const stdout = discardStdout ? 'ignore' : this.passthroughStdout();
        const stdio: StdioOptions = [options.input === undefined ? 'ignore' : 'pipe', stdout, this.options.childStderr];
        const result = spawnSync(argv[0]!, argv.slice(1), {
            cwd: options.cwd ?? this.options.cwd,
            env: this.envFor(options),
            input: options.input,
            stdio,
            maxBuffer: MAX_BUFFER,
        });
        return result.error ? null : result.status;
    }

    private passthroughStdout(): 'inherit' | 'ignore' | number {
        switch (this.options.passthrough) {
            case 'inherit':
                return 'inherit';
            case 'stderr':
                return this.options.childStderr === 'inherit' ? 2 : 'ignore';
            case 'ignore':
                return 'ignore';
        }
    }

    private envFor(options: CommandOptions): NodeJS.ProcessEnv {
        return options.env ? { ...this.options.env, ...options.env } : this.options.env;
    }
}

function commandFailed(argv: string[], status: number | null): ReleaseError {
    const name = argv.slice(0, argv[0] === 'asc' || argv[0] === 'git' ? 2 : 1).join(' ');
    return status === null
        ? new ReleaseError(`could not start ${name}`)
        : new ReleaseError(`${name} failed (exit ${status})`, status);
}

export function formatCommand(argv: string[], cwd?: string): string {
    const command = argv.map(shellQuote).join(' ');
    return cwd ? `+ cd ${shellQuote(cwd)} && ${command}` : `+ ${command}`;
}

/** The quoting of bash's `printf %q`. */
export function shellQuote(value: string): string {
    if (value === '') return "''";
    if (/[\u0000-\u001f\u007f]/.test(value)) return ansiCQuote(value);
    let out = '';
    for (let i = 0; i < value.length; i++) {
        const c = value[i]!;
        const tilde = c === '~' && (i === 0 || value[i - 1] === ':' || value[i - 1] === '=');
        if (BACKSLASHED.has(c) || (c === '#' && i === 0) || tilde) out += '\\';
        out += c;
    }
    return out;
}

const BACKSLASHED = new Set([...' !"$&\'()*,;<>?[\\]^`{|}']);

function ansiCQuote(value: string): string {
    const named: Record<string, string> = { '\x07': 'a', '\b': 'b', '\x1b': 'E', '\f': 'f', '\n': 'n', '\r': 'r', '\t': 't', '\v': 'v', '\\': '\\', "'": "'" };
    let out = "$'";
    for (const c of value) {
        const code = c.codePointAt(0)!;
        if (named[c]) out += `\\${named[c]}`;
        else if (code < 0x20 || code === 0x7f) out += `\\${code.toString(8).padStart(3, '0')}`;
        else out += c;
    }
    return `${out}'`;
}
