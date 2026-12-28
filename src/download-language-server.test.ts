import * as assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { suite, test, type TestContext } from 'node:test';

import downloadLanguageServerIfRequired, {
    compareVersions,
    MINIMUM_VERSION,
    newestInstalledVersion,
    parseChecksums,
    parseReleasesFeed,
    platformName,
    pruneInstalls,
    type LatestVersion,
    type LatestVersionStore,
} from './download-language-server.ts';

const RELEASES_URL = 'https://github.com/smithy-lang/smithy-language-server/releases';
const DAY_MS = 24 * 60 * 60 * 1000;

const logger = { info: () => {}, warn: () => {} };
const asset = `smithy-language-server-${platformName(process.platform, process.arch)}.zip`;
const launchScriptName = process.platform === 'win32' ? 'smithy-language-server.bat' : 'smithy-language-server';

// A release zip with bin/smithy-language-server (mode 755), bin/smithy-language-server.bat, and
// lib/smithy-language-server.jar (both mode 644).
const zip = await readFile(join(import.meta.dirname, 'fixtures', 'smithy-language-server.zip'));
const zipSha256 = createHash('sha256').update(zip).digest('hex');

// Returns a new directory for global storage, deleted when the test finishes.
async function storageDir(t: TestContext): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'smithy-vscode-'));
    // maxRetries, because pruning isn't awaited and may still be reading the directory.
    t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
    return dir;
}

// Returns a store holding `stored`, the last attempt to resolve latest.release, if any.
function newStore(stored?: LatestVersion): LatestVersionStore {
    return {
        extensionVersion: '0.12.0',
        get: () => stored,
        update: async (latestVersion) => void (stored = latestVersion),
    };
}

// Creates an installed `version` under `installRoot`.
async function install(installRoot: string, version: string): Promise<string> {
    const installDir = join(installRoot, version);
    await mkdir(join(installDir, 'bin'), { recursive: true });
    await writeFile(join(installDir, 'bin', launchScriptName), '');
    return installDir;
}

// The URL that fetch requests for `input`.
const urlOf = (input: string | URL | Request) => (input instanceof Request ? input.url : String(input));

// Answers fetch requests for `${RELEASES_URL}/<path>` with `routes[path]`, and others with a 404.
// Returns the mock, which is restored automatically when the test finishes.
function stubReleases(t: TestContext, routes: Record<string, () => Response | Promise<Response>>) {
    return t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
        const url = urlOf(input);
        const route = url.startsWith(`${RELEASES_URL}/`) ? routes[url.slice(RELEASES_URL.length + 1)] : undefined;
        return route ? route() : new Response('Not Found', { status: 404, statusText: 'Not Found' });
    });
}

// Routes that serve the fixture zip as release `version`.
function release(version: string, sha256 = zipSha256): Record<string, () => Response> {
    return {
        [`download/${version}/checksums_sha256.txt`]: () => new Response(`${sha256}  ${asset}\n`),
        [`download/${version}/${asset}`]: () => new Response(zip),
    };
}

// The version `n` minor versions after MINIMUM_VERSION, such as 0.9.0 for 1 when the minimum is 0.8.0.
function minorAfterMinimum(n: number): string {
    const [major, minor] = MINIMUM_VERSION.split('.');
    return `${major}.${Number(minor) + n}.0`;
}

// A pid that no process uses.
function exitedPid(): number {
    return spawnSync(process.execPath, ['-e', '']).pid!;
}

suite('compareVersions', () => {
    test('Should sort versions by their numbers', () => {
        assert.deepEqual(['0.10.0', '0.9.0', '0.8.0'].sort(compareVersions), ['0.8.0', '0.9.0', '0.10.0']);
    });
});

suite('platformName', () => {
    test('Should name the zip for each supported platform', () => {
        assert.equal(platformName('darwin', 'arm64'), 'darwin-aarch64');
        assert.equal(platformName('darwin', 'x64'), 'darwin-x86_64');
        assert.equal(platformName('linux', 'arm64'), 'linux-aarch64');
        assert.equal(platformName('linux', 'x64'), 'linux-x86_64');
        assert.equal(platformName('win32', 'x64'), 'windows-x86_64');
        assert.equal(platformName('win32', 'arm64'), 'windows-x86_64');
    });

    test('Should throw for unsupported platforms', () => {
        assert.throws(() => platformName('linux', 'ia32'), /isn't available for linux-ia32/);
        assert.throws(() => platformName('freebsd', 'x64'), /isn't available for freebsd-x64/);
    });
});

suite('parseChecksums', () => {
    test('Should parse sha256sum lines', () => {
        const a = 'a'.repeat(64);
        const b = 'b'.repeat(64);
        const checksums = parseChecksums(`${a}  first.zip\n${b} *second.zip\r\nnot a checksum\n`);

        assert.deepEqual(
            checksums,
            new Map([
                ['first.zip', a],
                ['second.zip', b],
            ])
        );
    });
});

suite('parseReleasesFeed', () => {
    // A releases feed like GitHub's, with an entry for each of `tags`.
    function feedOf(tags: string[]): string {
        const entries = tags.map(
            (tag) => `
  <entry>
    <id>tag:github.com,2008:Repository/318516123/${tag}</id>
    <link rel="alternate" type="text/html" href="${RELEASES_URL}/tag/${tag}"/>
    <title>${tag}</title>
  </entry>`
        );
        return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="en-US">
  <id>tag:github.com,2008:https://github.com/smithy-lang/smithy-language-server/releases</id>
  <title>Release notes from smithy-language-server</title>${entries.join('')}
</feed>`;
    }

    test('Should list the supported versions, newest first', () => {
        const tags = [minorAfterMinimum(1), minorAfterMinimum(2), 'nightly', '0.7.0', MINIMUM_VERSION];
        assert.deepEqual(parseReleasesFeed(feedOf(tags)), [
            minorAfterMinimum(2),
            minorAfterMinimum(1),
            MINIMUM_VERSION,
        ]);
    });

    test('Should list no versions for a feed without entries', () => {
        assert.deepEqual(parseReleasesFeed(feedOf([])), []);
    });

    test("Should throw for well-formed XML that isn't an Atom feed", () => {
        // An XHTML page, like a proxy's block page.
        const page = '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Access denied</p></body></html>';
        assert.throws(() => parseReleasesFeed(page), {
            message: 'Expected an Atom feed, but the root element is <html>',
        });
    });
});

suite('downloadLanguageServerIfRequired', () => {
    test('Should install a pinned version', async (t) => {
        const storage = await storageDir(t);
        stubReleases(t, release('0.9.0'));

        const server = await downloadLanguageServerIfRequired(storage, '0.9.0', logger, newStore());

        const installDir = join(storage, 'language-server', '0.9.0');
        assert.equal(server.version, '0.9.0');
        assert.equal(server.launchScript, join(installDir, 'bin', launchScriptName));
        assert.equal(server.classpath, join(installDir, 'lib', '*'));
        assert.equal(await readFile(join(installDir, 'lib', 'smithy-language-server.jar'), 'utf8'), 'jar\n');
    });

    test('Should restore execute permissions', { skip: process.platform === 'win32' }, async (t) => {
        const storage = await storageDir(t);
        stubReleases(t, release('0.9.0'));

        const { launchScript } = await downloadLanguageServerIfRequired(storage, '0.9.0', logger, newStore());

        const libDir = join(storage, 'language-server', '0.9.0', 'lib');
        assert.equal((await stat(launchScript)).mode & 0o777, 0o755);
        assert.equal((await stat(join(libDir, 'smithy-language-server.jar'))).mode & 0o111, 0);
    });

    test('Should install the version that VERSION names for latest.release', async (t) => {
        const storage = await storageDir(t);
        await install(join(storage, 'language-server'), '0.9.0');
        stubReleases(t, { 'latest/download/VERSION': () => new Response('0.10.0\n'), ...release('0.10.0') });

        const server = await downloadLanguageServerIfRequired(storage, 'latest.release', logger, newStore());

        assert.equal(server.version, '0.10.0');
        assert.equal(server.fallback, undefined);
    });

    test('Should use an installed pinned version without fetching', async (t) => {
        const storage = await storageDir(t);
        await install(join(storage, 'language-server'), '0.9.0');
        const fetch = stubReleases(t, {});

        const server = await downloadLanguageServerIfRequired(storage, '0.9.0', logger, newStore());

        assert.equal(server.version, '0.9.0');
        assert.equal(fetch.mock.callCount(), 0);
    });

    test('Should fetch only VERSION for latest.release when that version is installed', async (t) => {
        const storage = await storageDir(t);
        await install(join(storage, 'language-server'), '0.9.0');
        const fetch = stubReleases(t, { 'latest/download/VERSION': () => new Response('0.9.0\n') });

        const server = await downloadLanguageServerIfRequired(storage, 'latest.release', logger, newStore());

        assert.equal(server.version, '0.9.0');
        assert.deepEqual(
            fetch.mock.calls.map((call) => urlOf(call.arguments[0])),
            [`${RELEASES_URL}/latest/download/VERSION`]
        );
    });

    test('Should use the stored version for latest.release for 24 hours without fetching VERSION', async (t) => {
        const storage = await storageDir(t);
        const store = newStore();
        let latest = '0.9.0';
        const version = t.mock.fn(() => new Response(`${latest}\n`));
        stubReleases(t, { 'latest/download/VERSION': version, ...release('0.9.0'), ...release('0.10.0') });
        t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
        const download = () => downloadLanguageServerIfRequired(storage, 'latest.release', logger, store);

        assert.equal((await download()).version, '0.9.0');
        assert.equal(version.mock.callCount(), 1);

        latest = '0.10.0';
        t.mock.timers.tick(DAY_MS - 1);
        const stored = await download();

        assert.equal(stored.version, '0.9.0');
        assert.equal(stored.fallback, undefined);
        assert.equal(version.mock.callCount(), 1);

        t.mock.timers.tick(1);

        assert.equal((await download()).version, '0.10.0');
        assert.equal(version.mock.callCount(), 2);
    });

    test("Should use the newest installed version for latest.release for 24 hours without fetching VERSION after it couldn't be fetched", async (t) => {
        const storage = await storageDir(t);
        const store = newStore();
        await install(join(storage, 'language-server'), MINIMUM_VERSION);
        let latest: string | undefined;
        const version = t.mock.fn(() => (latest ? new Response(`${latest}\n`) : new Response('', { status: 500 })));
        stubReleases(t, { 'latest/download/VERSION': version, ...release(minorAfterMinimum(1)) });
        t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
        const download = () => downloadLanguageServerIfRequired(storage, 'latest.release', logger, store);

        const fetchFailed = await download();

        assert.equal(fetchFailed.version, MINIMUM_VERSION);
        assert.deepEqual(fetchFailed.fallback, {});
        assert.equal(version.mock.callCount(), 1);

        latest = minorAfterMinimum(1);
        t.mock.timers.tick(DAY_MS - 1);
        const stored = await download();

        assert.equal(stored.version, MINIMUM_VERSION);
        assert.deepEqual(stored.fallback, {});
        assert.equal(version.mock.callCount(), 1);

        t.mock.timers.tick(1);
        const latestServer = await download();

        assert.equal(latestServer.version, minorAfterMinimum(1));
        assert.equal(latestServer.fallback, undefined);
        assert.equal(version.mock.callCount(), 2);
    });

    test('Should fetch VERSION again for latest.release after the extension is updated', async (t) => {
        const storage = await storageDir(t);
        const store = newStore();
        let latest = '0.9.0';
        const version = t.mock.fn(() => new Response(`${latest}\n`));
        stubReleases(t, { 'latest/download/VERSION': version, ...release('0.9.0'), ...release('0.10.0') });

        await downloadLanguageServerIfRequired(storage, 'latest.release', logger, store);
        latest = '0.10.0';
        const server = await downloadLanguageServerIfRequired(storage, 'latest.release', logger, {
            ...store,
            extensionVersion: '0.13.0',
        });

        assert.equal(server.version, '0.10.0');
        assert.equal(version.mock.callCount(), 2);
    });

    test('Should fetch VERSION again for latest.release after a newer version is pinned', async (t) => {
        const storage = await storageDir(t);
        const store = newStore();
        let latest = '0.9.0';
        const version = t.mock.fn(() => new Response(`${latest}\n`));
        stubReleases(t, { 'latest/download/VERSION': version, ...release('0.9.0'), ...release('0.10.0') });

        await downloadLanguageServerIfRequired(storage, 'latest.release', logger, store);
        latest = '0.10.0';
        await downloadLanguageServerIfRequired(storage, '0.10.0', logger, store);
        const server = await downloadLanguageServerIfRequired(storage, 'latest.release', logger, store);

        assert.equal(server.version, '0.10.0');
        assert.equal(version.mock.callCount(), 2);
    });

    test('Should keep the stored latest.release version after starting a newer pinned version that is already installed', async (t) => {
        const storage = await storageDir(t);
        await install(join(storage, 'language-server'), '0.11.0');
        const store = newStore({ version: '0.10.0', attemptedAt: Date.now(), extensionVersion: '0.12.0' });
        stubReleases(t, {});

        await downloadLanguageServerIfRequired(storage, '0.11.0', logger, store);

        assert.equal(store.get()?.version, '0.10.0');
    });

    test('Should use the stored version for latest.release after an older version is pinned', async (t) => {
        const storage = await storageDir(t);
        const store = newStore();
        const version = t.mock.fn(() => new Response('0.10.0\n'));
        stubReleases(t, { 'latest/download/VERSION': version, ...release('0.9.0'), ...release('0.10.0') });

        await downloadLanguageServerIfRequired(storage, 'latest.release', logger, store);
        await downloadLanguageServerIfRequired(storage, '0.9.0', logger, store);
        const server = await downloadLanguageServerIfRequired(storage, 'latest.release', logger, store);

        assert.equal(server.version, '0.10.0');
        assert.equal(version.mock.callCount(), 1);
    });

    test('Should fetch VERSION again for latest.release when the last attempt is in the future', async (t) => {
        const storage = await storageDir(t);
        const store = newStore();
        let latest = '0.9.0';
        const version = t.mock.fn(() => new Response(`${latest}\n`));
        stubReleases(t, { 'latest/download/VERSION': version, ...release('0.9.0'), ...release('0.10.0') });
        const now = Date.now();
        t.mock.timers.enable({ apis: ['Date'], now });
        const download = () => downloadLanguageServerIfRequired(storage, 'latest.release', logger, store);

        await download();
        latest = '0.10.0';
        t.mock.timers.setTime(now - 1);

        assert.equal((await download()).version, '0.10.0');
        assert.equal(version.mock.callCount(), 2);
    });

    test("Should store no version for latest.release when VERSION isn't an exact version", async (t) => {
        const storage = await storageDir(t);
        const store = newStore();
        await install(join(storage, 'language-server'), MINIMUM_VERSION);
        stubReleases(t, { 'latest/download/VERSION': () => new Response('nightly\n') });

        const server = await downloadLanguageServerIfRequired(storage, 'latest.release', logger, store);

        assert.equal(server.version, MINIMUM_VERSION);
        assert.deepEqual(server.fallback, {});
        assert.ok(store.get(), 'the attempt should be stored');
        assert.equal(store.get()?.version, undefined);
    });

    test("Should use the newest installed version for latest.release when the stored version isn't an exact version", async (t) => {
        const storage = await storageDir(t);
        const store = newStore({ version: 'nightly', attemptedAt: Date.now(), extensionVersion: '0.12.0' });
        await install(join(storage, 'language-server'), MINIMUM_VERSION);
        const fetch = stubReleases(t, {});

        const server = await downloadLanguageServerIfRequired(storage, 'latest.release', logger, store);

        assert.equal(server.version, MINIMUM_VERSION);
        assert.deepEqual(server.fallback, {});
        assert.equal(fetch.mock.callCount(), 0);
    });

    test("Should fetch VERSION again for latest.release when it couldn't be fetched and nothing is installed", async (t) => {
        const storage = await storageDir(t);
        const store = newStore();
        let latest: string | undefined;
        const version = () => (latest ? new Response(`${latest}\n`) : new Response('', { status: 500 }));
        stubReleases(t, { 'latest/download/VERSION': version, ...release('0.9.0') });
        const download = () => downloadLanguageServerIfRequired(storage, 'latest.release', logger, store);

        await assert.rejects(download(), /responded with 500/);

        latest = '0.9.0';

        assert.equal((await download()).version, '0.9.0');
    });

    test('Should throw and leave no install directory on a checksum mismatch', async (t) => {
        const storage = await storageDir(t);
        stubReleases(t, release('0.9.0', 'f'.repeat(64)));

        await assert.rejects(
            downloadLanguageServerIfRequired(storage, '0.9.0', logger, newStore()),
            new RegExp(`Checksum mismatch for ${asset}`)
        );

        assert.deepEqual(await readdir(join(storage, 'language-server')), []);
    });

    test('Should throw when the release has no zip for this platform', async (t) => {
        const storage = await storageDir(t);
        stubReleases(t, {
            'download/0.9.0/checksums_sha256.txt': () =>
                new Response(`${zipSha256}  smithy-language-server-other.zip\n`),
        });

        await assert.rejects(
            downloadLanguageServerIfRequired(storage, '0.9.0', logger, newStore()),
            /smithy-language-server 0.9.0 has no release zip for this platform/
        );

        assert.deepEqual(await readdir(join(storage, 'language-server')), []);
    });

    test('Should throw for a pinned version that responds with 404, even if another version is installed', async (t) => {
        const storage = await storageDir(t);
        await install(join(storage, 'language-server'), '0.9.0');
        stubReleases(t, {});
        const warn = t.mock.fn();

        await assert.rejects(downloadLanguageServerIfRequired(storage, '0.99.0', { ...logger, warn }, newStore()), {
            message: 'smithy-language-server 0.99.0 has no GitHub release (404 Not Found)',
        });
        assert.deepEqual(
            warn.mock.calls.map((call) => call.arguments),
            [[`${RELEASES_URL}/download/0.99.0/checksums_sha256.txt responded with 404: Not Found`]]
        );

        assert.deepEqual(await readdir(join(storage, 'language-server')), ['0.9.0']);
    });

    test('Should throw the status for a pinned version whose checksums respond with an error other than 404', async (t) => {
        const storage = await storageDir(t);
        stubReleases(t, {
            'download/0.99.0/checksums_sha256.txt': () =>
                new Response('', { status: 503, statusText: 'Service Unavailable' }),
        });

        await assert.rejects(downloadLanguageServerIfRequired(storage, '0.99.0', logger, newStore()), {
            message: 'GitHub responded with 503 Service Unavailable',
        });
    });

    test("Should use the newest installed version for latest.release when VERSION can't be fetched", async (t) => {
        const storage = await storageDir(t);
        await install(join(storage, 'language-server'), MINIMUM_VERSION);
        stubReleases(t, { 'latest/download/VERSION': () => new Response('', { status: 500 }) });

        const server = await downloadLanguageServerIfRequired(storage, 'latest.release', logger, newStore());

        assert.equal(server.version, MINIMUM_VERSION);
        assert.deepEqual(server.fallback, {});
    });

    test('Should use the newest installed version for latest.release when the zip download fails', async (t) => {
        const storage = await storageDir(t);
        await install(join(storage, 'language-server'), MINIMUM_VERSION);
        const latest = minorAfterMinimum(1);
        stubReleases(t, {
            'latest/download/VERSION': () => new Response(`${latest}\n`),
            ...release(latest),
            [`download/${latest}/${asset}`]: () => new Response('', { status: 500 }),
        });

        const server = await downloadLanguageServerIfRequired(storage, 'latest.release', logger, newStore());

        assert.equal(server.version, MINIMUM_VERSION);
        assert.deepEqual(server.fallback, { latestVersion: latest });
        assert.deepEqual(await readdir(join(storage, 'language-server')), [MINIMUM_VERSION]);
    });

    test('Should throw for latest.release when nothing is installed and VERSION fails', async (t) => {
        const storage = await storageDir(t);
        stubReleases(t, {
            'latest/download/VERSION': () => new Response('', { status: 503, statusText: 'Service Unavailable' }),
        });
        const warn = t.mock.fn();

        await assert.rejects(
            downloadLanguageServerIfRequired(storage, 'latest.release', { ...logger, warn }, newStore()),
            { message: 'GitHub responded with 503 Service Unavailable' }
        );
        assert.deepEqual(
            warn.mock.calls.map((call) => call.arguments),
            [[`${RELEASES_URL}/latest/download/VERSION responded with 503: Service Unavailable`]]
        );
    });

    test('Should use the version that another window finished downloading first', async (t) => {
        const storage = await storageDir(t);
        const installRoot = join(storage, 'language-server');
        stubReleases(t, {
            ...release('0.9.0'),
            [`download/0.9.0/${asset}`]: async () => {
                const installDir = await install(installRoot, '0.9.0');
                await writeFile(join(installDir, 'other-window'), '');
                return new Response(zip);
            },
        });

        const server = await downloadLanguageServerIfRequired(storage, '0.9.0', logger, newStore());

        assert.equal(server.version, '0.9.0');
        assert.ok((await readdir(join(installRoot, '0.9.0'))).includes('other-window'));
        assert.deepEqual(await readdir(installRoot), ['0.9.0']);
    });
});

suite('newestInstalledVersion', () => {
    test('Should return the newest version that has a launch script', async (t) => {
        const installRoot = join(await storageDir(t), 'language-server');
        await install(installRoot, minorAfterMinimum(1));
        await install(installRoot, minorAfterMinimum(2));
        await mkdir(join(installRoot, minorAfterMinimum(3)));
        await mkdir(join(installRoot, '.download-abc'));

        assert.equal(await newestInstalledVersion(installRoot), minorAfterMinimum(2));
    });

    test('Should ignore versions older than the minimum', async (t) => {
        const installRoot = join(await storageDir(t), 'language-server');
        await install(installRoot, '0.7.0');

        assert.equal(await newestInstalledVersion(installRoot), undefined);
    });

    test("Should return undefined when the install directory doesn't exist", async (t) => {
        assert.equal(await newestInstalledVersion(join(await storageDir(t), 'language-server')), undefined);
    });
});

suite('pruneInstalls', () => {
    // Creates an installed `version` that window `pid` last started `ageMs` ago.
    async function installUsedBy(installRoot: string, version: string, pid: number, ageMs: number) {
        const marker = join(await install(installRoot, version), `.in-use-${pid}`);
        await writeFile(marker, '');
        const time = new Date(Date.now() - ageMs);
        await utimes(marker, time, time);
    }

    // Creates directory `name` under `installRoot`, last modified `ageMs` ago.
    async function dirOfAge(installRoot: string, name: string, ageMs: number) {
        const dir = join(installRoot, name);
        await mkdir(dir);
        const time = new Date(Date.now() - ageMs);
        await utimes(dir, time, time);
    }

    test('Should keep versions that a running window uses or that started in the last 30 days', async (t) => {
        const installRoot = join(await storageDir(t), 'language-server');
        await install(installRoot, '0.10.0');
        await installUsedBy(installRoot, '0.8.0', process.pid, 60 * DAY_MS);
        await installUsedBy(installRoot, '0.9.0', exitedPid(), 29 * DAY_MS);

        await pruneInstalls(installRoot, '0.10.0', logger);

        assert.deepEqual((await readdir(installRoot)).sort(), ['0.10.0', '0.8.0', '0.9.0']);
    });

    test('Should delete versions that no window started in the last 30 days', async (t) => {
        const installRoot = join(await storageDir(t), 'language-server');
        await install(installRoot, '0.10.0');
        await installUsedBy(installRoot, '0.9.0', exitedPid(), 31 * DAY_MS);

        await pruneInstalls(installRoot, '0.10.0', logger);

        assert.deepEqual(await readdir(installRoot), ['0.10.0']);
    });

    test('Should delete .download-* directories older than a day and .delete-* directories', async (t) => {
        const installRoot = join(await storageDir(t), 'language-server');
        await install(installRoot, '0.10.0');
        await dirOfAge(installRoot, '.download-old', 2 * DAY_MS);
        await dirOfAge(installRoot, '.download-new', 0);
        await dirOfAge(installRoot, '.delete-old', 0);

        await pruneInstalls(installRoot, '0.10.0', logger);

        assert.deepEqual((await readdir(installRoot)).sort(), ['.download-new', '0.10.0']);
    });
});
