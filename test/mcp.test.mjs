// Runs from release.test.sh, which provides the fixture repositories and fake commands.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const { CLI, DEMO_REPO, PLAIN_REPO, LOG, VERSION } = process.env;
const SECRETS = [process.env.FIXTURE_PASSCODE, process.env.FIXTURE_TICKET, process.env.FIXTURE_REVIEW_PASSWORD];
let client;

before(async () => {
    client = new Client({ name: 'asc-ship-test', version: '0.0.0' });
    await client.connect(
        new StdioClientTransport({
            command: process.execPath,
            args: [CLI, 'mcp', '--app', `demo=${DEMO_REPO}`, '--app', `plain=${PLAIN_REPO}`],
            env: { ...process.env, EXISTING_TAG: '1', EXISTING_DETAIL: '1' },
            stderr: 'pipe',
        }),
    );
});
after(async () => client?.close());

const log = () => readFileSync(LOG, 'utf8');

/** Calls a tool; a rejected call counts as an error result. */
async function call(name, args) {
    try {
        return await client.callTool({ name, arguments: args });
    } catch (error) {
        return { isError: true, content: [{ type: 'text', text: String(error?.message ?? error) }] };
    }
}

function assertNoSecret(value) {
    const text = JSON.stringify(value);
    for (const secret of SECRETS) assert.ok(!text.includes(secret), 'secret in MCP response');
}

test('exactly the read-only tools are offered', async () => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ['list_builds', 'plan', 'preflight', 'review_status']);
    for (const tool of tools) assert.equal(tool.annotations?.readOnlyHint, true, tool.name);
});

test('review_status returns enumerated values only', async () => {
    const result = await call('review_status', { app: 'demo', version: VERSION });
    assert.ok(!result.isError, JSON.stringify(result));
    assert.deepEqual(result.structuredContent, { version: VERSION, state: 'PREPARE_FOR_SUBMISSION', releaseType: 'MANUAL', build: '42', reviewSubmission: 'WAITING_FOR_REVIEW' });
});

test('an app outside the allowlist is rejected', async () => {
    writeFileSync(LOG, '');
    for (const app of ['other', PLAIN_REPO, '../demo', '/etc']) {
        const result = await call('review_status', { app, version: VERSION });
        assert.equal(result.isError, true, app);
    }
    assert.equal(log(), '', 'nothing ran for a rejected app');
});

test('a path in tool input is not honored', async () => {
    writeFileSync(LOG, '');
    const result = await call('review_status', { app: 'demo', version: VERSION, root: PLAIN_REPO, config: `${PLAIN_REPO}/asc-ship.config.json` });
    assert.ok(!result.isError, JSON.stringify(result));
    assert.match(log(), /--app 1234567890 /);
    assert.doesNotMatch(log(), /1234567891/);
});

test('version and build formats are validated', async () => {
    writeFileSync(LOG, '');
    assert.equal((await call('review_status', { app: 'demo', version: '1.1; rm -rf /' })).isError, true);
    assert.equal((await call('preflight', { app: 'demo', version: VERSION, build: '042' })).isError, true);
    assert.equal(log(), '');
});

test('preflight signs in but never returns the passcode or ticket', async () => {
    writeFileSync(LOG, '');
    const result = await call('preflight', { app: 'demo', version: VERSION, build: '42' });
    assert.ok(!result.isError, JSON.stringify(result));
    assert.equal(result.structuredContent.ok, true);
    assert.equal(result.structuredContent.checks.reviewAccount, 'ok');
    assert.match(log(), /^curl /m);
    assertNoSecret(result);
});

test('list_builds returns build numbers and states', async () => {
    const result = await call('list_builds', { app: 'demo', version: VERSION });
    assert.deepEqual(result.structuredContent, { version: VERSION, builds: [{ build: '41', processingState: 'VALID' }, { build: '42', processingState: 'PROCESSING' }] });
});

test('plan is a forced dry-run and returns the command to run', async () => {
    writeFileSync(LOG, '');
    const result = await call('plan', {
        app: 'demo',
        step: 'prepare',
        version: VERSION,
        releaseType: 'MANUAL',
        changes: 'New fixes.',
        whatsNew: { ja: '改善しました。', 'en-US': 'Improved.' },
    });
    assert.ok(!result.isError, JSON.stringify(result));
    const { command, steps, files } = result.structuredContent;
    assert.equal(
        command,
        `cd ${DEMO_REPO} && scripts/release.sh prepare ${VERSION} --release-type MANUAL --changes tmp/release/input-${VERSION}/changes.txt --whats-new ja=tmp/release/input-${VERSION}/whats-new-ja.txt --whats-new en-US=tmp/release/input-${VERSION}/whats-new-en-US.txt`,
    );
    assert.equal(files.length, 3);
    assert.ok(steps.some((s) => s.startsWith('asc versions create --app 1234567890')));
    assert.ok(steps.includes('asc api POST /v1/appStoreReviewDetails --confirm --body-file -'));
    assert.doesNotMatch(log(), /versions create|metadata apply|api POST|api PATCH|^hook/m);
    assertNoSecret(result);

    writeFileSync(LOG, '');
    const submit = await call('plan', { app: 'demo', step: 'submit', version: VERSION, build: '42' });
    assert.ok(!submit.isError, JSON.stringify(submit));
    assert.ok(submit.structuredContent.steps.some((s) => s.startsWith('asc review submit')));
    assert.doesNotMatch(log(), /attach-build|review submit|^curl /m);
});

test('plan reports validation errors without running anything', async () => {
    writeFileSync(LOG, '');
    const result = await call('plan', { app: 'demo', step: 'prepare', version: VERSION, releaseType: 'MANUAL', changes: 'a\n\nb', whatsNew: { ja: 'x', 'en-US': 'y' } });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /Changes must not contain blank lines/);
    assert.equal(log(), '');
});
