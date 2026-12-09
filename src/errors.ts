/**
 * An expected failure with a message written by asc-ship itself.
 * Messages must never contain App Store Connect response text or secrets:
 * the CLI prints them and the MCP server returns them.
 */
export class ReleaseError extends Error {
    constructor(message: string, readonly exitCode = 1) {
        super(message);
    }
}

export function fail(message: string): never {
    throw new ReleaseError(message);
}
