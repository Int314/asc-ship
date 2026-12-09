import { realpathSync } from 'node:fs';
import path from 'node:path';
import { CONFIG_FILE, loadConfig } from './config.js';
import type { Context } from './context.js';
import { Runner, type RunnerOptions } from './exec.js';

/** The environment every external command runs with. */
export function childEnv(): NodeJS.ProcessEnv {
    return { ...process.env, ASC_TELEMETRY_DISABLED: '1' };
}

/**
 * The working directory as the shell spelled it, so that echoed paths match what the user
 * typed (macOS temp and home paths often go through symlinks).
 */
export function workingDirectory(): string {
    const cwd = process.cwd();
    const logical = process.env.PWD;
    if (logical && path.isAbsolute(logical)) {
        try {
            if (realpathSync(logical) === realpathSync(cwd)) return logical;
        } catch {
            // Fall through to the physical path.
        }
    }
    return cwd;
}

export function openApp(configFile: string, runner: Omit<RunnerOptions, 'env' | 'cwd'>): Context {
    const config = loadConfig(configFile);
    const root = path.dirname(configFile);
    return { config, root, run: new Runner({ ...runner, env: childEnv(), cwd: root }) };
}

export function defaultConfigFile(root: string): string {
    return path.join(root, CONFIG_FILE);
}
