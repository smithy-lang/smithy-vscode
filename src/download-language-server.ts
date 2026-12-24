import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { access, chmod, mkdir, mkdtemp, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pipeline } from 'node:stream/promises';

import { DOMParser } from '@xmldom/xmldom';
import StreamZip from 'node-stream-zip';

const RELEASES_URL = 'https://github.com/smithy-lang/smithy-language-server/releases';

// The first release after 0.7.0, whose zips use a different Windows name and layout.
export const MINIMUM_VERSION = '0.8.0';

// Matches an exact version such as 0.9.0, and not anything else, such as a range.
const EXACT_VERSION = /^\d+\.\d+\.\d+$/;

// Compares the numbers in versions, so 0.10.0 sorts after 0.9.0.
export const compareVersions = new Intl.Collator('en', { numeric: true }).compare;

export function isSupportedVersion(version: string): boolean {
    return EXACT_VERSION.test(version) && compareVersions(version, MINIMUM_VERSION) >= 0;
}

// The methods of the extension's output channel that this module uses.
export interface Logger {
    info(message: string): void;
    warn(message: string): void;
}

// The last attempt to resolve latest.release: when it was made, the extension version that made it,
// and the version it resolved to, if it succeeded.
export interface LatestVersion {
    version?: string;
    attemptedAt: number;
    extensionVersion: string;
}

// Reads and writes the last attempt to resolve latest.release, which this extension version,
// `extensionVersion`, makes. update(undefined) deletes it.
export interface LatestVersionStore {
    extensionVersion: string;
    get(): Partial<LatestVersion> | undefined;
    update(latestVersion: LatestVersion | undefined): PromiseLike<void>;
}

// Why latest.release runs an installed version instead of the latest release: `latestVersion` is the
// latest release, which couldn't be downloaded, or undefined if checking for it failed.
export interface Fallback {
    latestVersion?: string;
}

// Name of the release zip for `platform` and `arch`, without the `smithy-language-server-` prefix
// and `.zip` suffix.
export function platformName(platform: NodeJS.Platform, arch: NodeJS.Architecture): string {
    const zipArch = arch === 'arm64' ? 'aarch64' : arch === 'x64' ? 'x86_64' : undefined;
    if (!zipArch || !['darwin', 'linux', 'win32'].includes(platform)) {
        throw new Error(`smithy-language-server isn't available for ${platform}-${arch}`);
    }
    // There is no Windows arm64 build. Windows on arm64 runs the x86_64 build under emulation.
    return platform === 'win32' ? 'windows-x86_64' : `${platform}-${zipArch}`;
}

// Returns the installed version, launch script, and classpath of smithy-language-server `version`
// (an exact version, or latest.release), downloading the release zip into `storagePath` if needed.
// latest.release is resolved once every 24 hours, and again after an extension update or after the
// download of a pinned version newer than the resolved one. `latestVersionStore` holds the result.
// For latest.release, falls back to the newest installed version if it can't be resolved or
// downloaded, and returns why in `fallback`. Then deletes the versions that no window uses.
export default async function downloadLanguageServerIfRequired(
    storagePath: string,
    version: string,
    logger: Logger,
    latestVersionStore: LatestVersionStore
): Promise<{ version: string; launchScript: string; classpath: string; fallback?: Fallback }> {
    // TODO: Remove deleteCoursier once most users have run a version after 0.10.2, which deletes
    // the Coursier binary that 0.10.2 and earlier downloaded.
    await deleteCoursier(storagePath);

    const installRoot = join(storagePath, 'language-server');
    let installDir: string;
    let downloaded = false;
    // The exact version to install, which is latest.release until it's resolved.
    let exactVersion = version;
    let fallback: Fallback | undefined;

    try {
        if (version === 'latest.release') {
            ({ version: exactVersion, fallback } = await resolveLatestVersion(installRoot, latestVersionStore, logger));
        }
        ({ installDir, downloaded } = await installLanguageServer(installRoot, exactVersion, logger));
    } catch (err) {
        const installed = version === 'latest.release' ? await newestInstalledVersion(installRoot) : undefined;
        if (!installed) {
            throw err;
        }
        logger.warn(`Couldn't install the latest smithy-language-server, using ${installed}: ${String(err)}`);
        installDir = join(installRoot, installed);
        fallback ??= exactVersion === 'latest.release' ? {} : { latestVersion: exactVersion };
    }

    // A newer pinned version that wasn't installed may have been released after the stored version was
    // resolved, so switching back to latest.release would downgrade.
    const latest = latestVersionStore.get()?.version;
    if (
        downloaded &&
        version !== 'latest.release' &&
        typeof latest === 'string' &&
        compareVersions(version, latest) > 0
    ) {
        await latestVersionStore
            .update(undefined)
            .then(undefined, (err: unknown) =>
                logger.warn(`Couldn't delete the stored latest smithy-language-server version: ${String(err)}`)
            );
    }

    try {
        await writeFile(join(installDir, `${IN_USE_PREFIX}${process.pid}`), '');
        // Not awaited, so pruning doesn't delay starting the server.
        pruneInstalls(installRoot, basename(installDir), logger).catch((err: unknown) =>
            logger.warn(`Couldn't delete old smithy-language-server versions: ${String(err)}`)
        );
    } catch (err) {
        logger.warn(`Couldn't mark ${installDir} as in use: ${String(err)}`);
    }

    return {
        version: basename(installDir),
        launchScript: getLaunchScript(installDir),
        classpath: join(installDir, 'lib', '*'),
        fallback,
    };
}

// Returns the directory of exact `version` under `installRoot`, downloading it if needed, and whether
// it downloaded it.
async function installLanguageServer(
    installRoot: string,
    version: string,
    logger: Logger
): Promise<{ installDir: string; downloaded: boolean }> {
    const installDir = join(installRoot, version);
    const launchScript = getLaunchScript(installDir);

    if (await exists(launchScript)) {
        return { installDir, downloaded: false };
    }

    logger.info(`Downloading smithy-language-server ${version}`);
    await mkdir(installRoot, { recursive: true });

    // Download and extract into a temporary directory that is renamed into place, so a partial
    // download never appears at `installDir`.
    const tempDir = await mkdtemp(join(installRoot, '.download-'));
    try {
        const releaseUrl = `${RELEASES_URL}/download/${version}`;
        const checksumsText = await fetchText(`${releaseUrl}/checksums_sha256.txt`, logger).catch((err: unknown) => {
            // GitHub responds with 404 for the files of a release that doesn't exist.
            if (err instanceof HttpError && err.status === 404) {
                throw new Error(`smithy-language-server ${version} has no GitHub release (404 Not Found)`, {
                    cause: err,
                });
            }

            throw err;
        });
        const checksums = parseChecksums(checksumsText);
        const asset = `smithy-language-server-${platformName(process.platform, process.arch)}.zip`;
        const expected = checksums.get(asset);

        if (!expected) {
            throw new Error(`smithy-language-server ${version} has no release zip for this platform`);
        }

        const zipFile = join(tempDir, asset);
        const sha256 = await downloadFile(`${releaseUrl}/${asset}`, zipFile, logger);

        if (sha256 !== expected) {
            throw new Error(`Checksum mismatch for ${asset}: expected ${expected}, got ${sha256}`);
        }

        const extractDir = join(tempDir, 'contents');
        await extractZip(zipFile, extractDir);

        try {
            await rename(extractDir, installDir);
        } catch (err) {
            // Another window may have finished the same download first.
            if (!(await exists(launchScript))) {
                throw err;
            }
        }
    } finally {
        await rm(tempDir, { recursive: true, force: true }).catch((err: unknown) =>
            logger.warn(`Couldn't delete ${tempDir}: ${String(err)}`)
        );
    }

    logger.info(`Installed smithy-language-server ${version} at ${installDir}`);
    return { installDir, downloaded: true };
}

// Each window writes `.in-use-<extension host pid>` into the version it runs, so other windows don't
// delete that version while its server is running, or for 30 days after it last started.
const IN_USE_PREFIX = '.in-use-';
const DAY_MS = 24 * 60 * 60 * 1000;
const KEEP_UNUSED_MS = 30 * DAY_MS;

// Deletes installed versions other than `keep` that no running window uses and that no window
// started in the last 30 days, and temporary directories left by interrupted downloads or deletions.
export async function pruneInstalls(installRoot: string, keep: string, logger: Logger): Promise<void> {
    for (const name of await readdir(installRoot)) {
        let dir = join(installRoot, name);
        try {
            if (name === keep) {
                // Delete the markers of windows that have exited, so they don't pile up.
                for (const marker of await readMarkers(dir)) {
                    if (!marker.running) {
                        await rm(marker.path, { force: true });
                    }
                }
                continue;
            }
            if (name.startsWith('.download-')) {
                // Another window may still be downloading into it.
                if (Date.now() - (await stat(dir)).mtimeMs < DAY_MS) {
                    continue;
                }
            } else if (!name.startsWith('.delete-')) {
                const markers = await readMarkers(dir);
                if (markers.some((marker) => marker.running || Date.now() - marker.mtimeMs < KEEP_UNUSED_MS)) {
                    continue;
                }
                // Rename first, so a partly deleted version is never used. On Windows, this fails
                // if the version is running.
                const deleteDir = join(installRoot, `.delete-${randomUUID()}`);
                await rename(dir, deleteDir);
                dir = deleteDir;
            }
            await rm(dir, { recursive: true, force: true });
            logger.info(`Deleted ${join(installRoot, name)}`);
        } catch (err) {
            logger.warn(`Couldn't delete ${dir}: ${String(err)}`);
        }
    }
}

async function readMarkers(installDir: string): Promise<{ path: string; running: boolean; mtimeMs: number }[]> {
    const names = (await readdir(installDir)).filter((name) => name.startsWith(IN_USE_PREFIX));
    return Promise.all(
        names.map(async (name) => {
            const markerPath = join(installDir, name);
            return {
                path: markerPath,
                running: isRunning(Number(name.slice(IN_USE_PREFIX.length))),
                mtimeMs: (await stat(markerPath)).mtimeMs,
            };
        })
    );
}

function isRunning(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        // EPERM means the process exists but belongs to another user.
        return (err as NodeJS.ErrnoException).code === 'EPERM';
    }
}

// Deletes Coursier binaries downloaded by earlier versions of the extension.
async function deleteCoursier(storagePath: string): Promise<void> {
    for (const name of ['coursier', 'coursier.exe']) {
        await rm(join(storagePath, name), { force: true }).catch(() => {});
    }
}

function getLaunchScript(installDir: string): string {
    const name = process.platform === 'win32' ? 'smithy-language-server.bat' : 'smithy-language-server';
    return join(installDir, 'bin', name);
}

// Resolves latest.release to the latest released version. If this extension version tried that in the
// last 24 hours, returns the version it resolved to, or the newest installed version and a `fallback`
// if it failed, without fetching it again.
async function resolveLatestVersion(
    installRoot: string,
    store: LatestVersionStore,
    logger: Logger
): Promise<{ version: string; fallback?: Fallback }> {
    const last = store.get();
    const attemptedAt = typeof last?.attemptedAt === 'number' ? last.attemptedAt : NaN;
    const sinceLastAttempt = Date.now() - attemptedAt;
    if (last?.extensionVersion === store.extensionVersion && sinceLastAttempt >= 0 && sinceLastAttempt < DAY_MS) {
        const resolved = typeof last.version === 'string' && EXACT_VERSION.test(last.version);
        const version = resolved ? last.version : await newestInstalledVersion(installRoot);
        // With no version to use, try again.
        if (version) {
            logger.info(
                `Not checking for the latest smithy-language-server, which was last checked at ` +
                    new Date(attemptedAt).toISOString()
            );
            return resolved ? { version } : { version, fallback: {} };
        }
    }

    let version: string | undefined;
    try {
        version = await fetchLatestVersion(logger);
        return { version };
    } finally {
        await store
            .update({ version, attemptedAt: Date.now(), extensionVersion: store.extensionVersion })
            .then(undefined, (err: unknown) =>
                logger.warn(`Couldn't store the latest smithy-language-server version: ${String(err)}`)
            );
    }
}

async function fetchLatestVersion(logger: Logger): Promise<string> {
    const version = (await fetchText(`${RELEASES_URL}/latest/download/VERSION`, logger)).trim();
    if (!EXACT_VERSION.test(version)) {
        throw new Error(`Unexpected latest smithy-language-server version: ${version}`);
    }
    return version;
}

export async function newestInstalledVersion(installRoot: string): Promise<string | undefined> {
    const entries = await readdir(installRoot).catch(() => []);
    // Newest first.
    const versions = entries.filter(isSupportedVersion).sort((a, b) => compareVersions(b, a));
    for (const version of versions) {
        if (await exists(getLaunchScript(join(installRoot, version)))) {
            return version;
        }
    }
    return undefined;
}

// Parses `<sha256>  <file name>` lines.
export function parseChecksums(text: string): Map<string, string> {
    const checksums = new Map<string, string>();
    for (const line of text.split('\n')) {
        const match = /^([0-9a-f]{64})\s+\*?(\S+)$/.exec(line.trim());
        if (match) {
            checksums.set(match[2], match[1]);
        }
    }
    return checksums;
}

// Parses the releases feed into the supported versions it lists, newest first. Throws if `text` isn't
// well-formed XML or isn't an Atom feed.
export function parseReleasesFeed(text: string): string[] {
    const releasesFeed = new DOMParser().parseFromString(text, 'text/xml');
    const rootTag = releasesFeed.documentElement?.tagName;
    if (rootTag !== 'feed') {
        throw new Error(`Expected an Atom feed, but the root element is <${rootTag}>`);
    }

    // Each entry's id ends with the release tag, e.g. tag:github.com,2008:Repository/318516123/0.10.0.
    // Only versions with a release zip can be downloaded.
    return Array.from(
        releasesFeed.getElementsByTagName('entry'),
        (entry) => entry.getElementsByTagName('id')[0]?.textContent?.split('/').pop() ?? ''
    )
        .filter(isSupportedVersion)
        .sort(compareVersions)
        .reverse();
}

// GitHub responded without a body or with a status other than 2xx. Its message is shown to users, so
// it leaves out the URL.
class HttpError extends Error {
    readonly status: number;

    constructor(response: Response) {
        super(`GitHub responded with ${response.status} ${response.statusText}`.trimEnd());
        this.status = response.status;
    }
}

// Fetches `url` from GitHub. Unless it responds with a body and a 2xx status, logs `url` with the
// status and throws an HttpError.
async function fetchOk(url: string, logger: Logger, init?: RequestInit): Promise<Response> {
    // fetch follows redirects by default, which GitHub release asset URLs rely on.
    const response = await fetch(url, init);
    if (!response.ok || !response.body) {
        await response.body?.cancel();
        logger.warn(`${url} responded with ${response.status}: ${response.statusText}`);
        throw new HttpError(response);
    }
    return response;
}

export async function fetchText(url: string, logger: Logger): Promise<string> {
    return (await fetchOk(url, logger, { signal: AbortSignal.timeout(30_000) })).text();
}

// Downloads `url` to `file` and returns its SHA-256.
async function downloadFile(url: string, file: string, logger: Logger): Promise<string> {
    const response = await fetchOk(url, logger);
    const hash = createHash('sha256');
    await pipeline(
        response.body!,
        async function* (source: AsyncIterable<Uint8Array>) {
            for await (const chunk of source) {
                hash.update(chunk);
                yield chunk;
            }
        },
        createWriteStream(file)
    );
    return hash.digest('hex');
}

// node-stream-zip rejects entries with absolute paths or `..` segments, so entries can't escape `dest`.
async function extractZip(zipFile: string, dest: string): Promise<void> {
    await mkdir(dest, { recursive: true });
    const zip = new StreamZip.async({ file: zipFile });
    try {
        await zip.extract(null, dest);
        // extract() ignores Unix permissions, so restore the exec bits on bin/* and lib/jspawnhelper.
        for (const entry of Object.values(await zip.entries())) {
            const mode = (entry.attr >>> 16) & 0o777;
            if (!entry.isDirectory && mode & 0o111) {
                await chmod(join(dest, entry.name), mode);
            }
        }
    } finally {
        await zip.close();
    }
}

function exists(file: string): Promise<boolean> {
    return access(file).then(
        () => true,
        () => false
    );
}
