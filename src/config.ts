import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as z from 'zod';
import { ReleaseError } from './errors.js';

export const CONFIG_FILE = 'asc-ship.config.json';

const relativePath = z
    .string()
    .min(1)
    .refine((p) => !path.isAbsolute(p) && !p.split(/[\\/]/).includes('..'), 'must be a path inside the repository');

/** An argv array; `{name}` placeholders must be in `allowed`. */
function argv(allowed: string[]) {
    return z
        .array(z.string().min(1))
        .min(1)
        .superRefine((items, ctx) => {
            for (const item of items) {
                for (const [, name] of item.matchAll(/\{([^}]*)\}/g)) {
                    if (!allowed.includes(name!)) {
                        ctx.addIssue({ code: 'custom', message: `unknown placeholder {${name}}; allowed: ${allowed.map((a) => `{${a}}`).join(' ')}` });
                    }
                }
            }
        });
}

const regex = z.string().refine((source) => {
    try {
        new RegExp(source);
        return true;
    } catch {
        return false;
    }
}, 'must be a valid regular expression');

const locale = z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, 'must be an App Store locale such as ja or en-US');

const hookArgv = argv(['root', 'version', 'metadataDir']);

export const configSchema = z.strictObject({
    appId: z.string().regex(/^[0-9]+$/, 'must be the numeric App Store Connect app ID'),
    name: z.string().min(1),
    releaseCommand: z.array(z.string().min(1)).min(1).optional(),
    ios: z
        .strictObject({
            project: relativePath.optional(),
            workspace: relativePath.optional(),
            scheme: z.string().min(1),
            productName: z.string().min(1).optional(),
            exportOptions: relativePath,
            versionFile: relativePath,
            xcodegen: relativePath.optional(),
            buildSettings: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*=/, 'must be NAME=value')).optional(),
        })
        .refine((ios) => (ios.project === undefined) !== (ios.workspace === undefined), 'set exactly one of project and workspace'),
    locales: z.array(locale).min(1).refine((l) => new Set(l).size === l.length, 'must not repeat a locale'),
    copyright: z.string().min(1).optional(),
    build: z
        .strictObject({
            checks: z
                .array(z.strictObject({ file: relativePath, pattern: regex.optional(), message: z.string().min(1) }))
                .optional(),
            preArchive: z.array(argv(['root', 'artifacts', 'version', 'build'])).optional(),
        })
        .optional(),
    prepare: z
        .strictObject({
            copyFields: z.array(z.string().regex(/^[a-zA-Z]+$/)).optional(),
            forbiddenText: z
                .array(
                    z.strictObject({
                        pattern: regex,
                        flags: z.string().regex(/^[imsu]*$/, 'may only contain i, m, s and u').optional(),
                        message: z.string().min(1),
                        whatsNew: z.boolean().optional(),
                        files: z.array(relativePath).optional(),
                    }),
                )
                .optional(),
            hooks: z
                .strictObject({ beforeCreate: hookArgv.optional(), afterCreate: hookArgv.optional(), afterApply: hookArgv.optional() })
                .optional(),
            screenshots: z
                .strictObject({
                    deviceType: z.string().regex(/^[A-Z0-9_]+$/),
                    locales: z.record(locale, relativePath).optional(),
                    keepInherited: z.array(locale).optional(),
                })
                .optional(),
            ageRating: z.record(z.string().regex(/^[a-zA-Z]+$/), z.union([z.boolean(), z.string(), z.null()])).optional(),
        })
        .optional(),
    reviewNotes: relativePath.optional(),
    reviewAccount: z.strictObject({ signInUrl: z.url({ protocol: /^https?$/ }) }).optional(),
    sentry: z.strictObject({ org: z.string().min(1), project: z.string().min(1) }).optional(),
});

export type Config = z.infer<typeof configSchema>;

export function loadConfig(file: string): Config {
    let text: string;
    try {
        text = readFileSync(file, 'utf8');
    } catch {
        throw new ReleaseError(`config not found: ${file}`);
    }
    let json: unknown;
    try {
        json = JSON.parse(text);
    } catch {
        throw new ReleaseError(`${file} is not valid JSON`);
    }
    const result = configSchema.safeParse(json);
    if (!result.success) {
        const lines = result.error.issues.map((issue) => `  ${issue.path.join('.') || '(root)'}: ${issue.message}`);
        throw new ReleaseError(`invalid ${path.basename(file)}:\n${lines.join('\n')}`);
    }
    return result.data;
}

/** Replaces `{name}` placeholders (validated at load time). */
export function fill(args: string[], values: Record<string, string>): string[] {
    return args.map((arg) => arg.replace(/\{([^}]*)\}/g, (_, name: string) => values[name] ?? `{${name}}`));
}
