import type { Runner } from './exec.js';

export function tagExists(run: Runner, tag: string): boolean {
    return run.capture(['git', 'show-ref', '--verify', '--quiet', `refs/tags/${tag}`]).status === 0;
}

export function gitOutput(run: Runner, args: string[]): string {
    return run.read(['git', ...args]).replace(/\n+$/, '');
}
