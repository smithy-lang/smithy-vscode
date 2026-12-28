import * as assert from 'node:assert';
import { globSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, dirname, relative, resolve } from 'node:path';
import { run as runNodeTests, type TestContext } from 'node:test';
import { spec } from 'node:test/reporters';
import { setTimeout } from 'node:timers/promises';

import type { Uri } from 'vscode';

// TODO: Replace with `import * as vscode from 'vscode'` once the engines.vscode floor supports it.
// On VS Code 1.114.0, importing 'vscode' from an ES module hangs the extension host.
export const vscode: typeof import('vscode') = createRequire(import.meta.url)('vscode');

export const getDocUri = (suiteDir: string, p: string) => vscode.Uri.file(resolve(suiteDir, 'workspace', p));

// Generous, since the first suite on a fresh machine downloads the language server.
const DEFAULT_TIMEOUT_MS = 180_000;
const POLL_INTERVAL_MS = 100;

// Polls `condition` until it returns a truthy value, which is then returned. Errors thrown by
// `condition` count as "not yet" and are reported if the timeout is reached.
export async function waitFor<T>(
    description: string,
    condition: () => T | Thenable<T>,
    timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<Exclude<T, false | 0 | '' | null | undefined>> {
    const deadline = Date.now() + timeoutMs;
    let lastError: unknown;
    while (Date.now() < deadline) {
        try {
            const result = await condition();
            if (result) {
                return result as Exclude<T, false | 0 | '' | null | undefined>;
            }
        } catch (err) {
            lastError = err;
        }
        await setTimeout(POLL_INTERVAL_MS);
    }
    throw new Error(`Timed out after ${timeoutMs} ms waiting for ${description}`, { cause: lastError });
}

// Waits for the extension to activate, which completes once the language server has finished
// `initialize`. That loads the workspace's projects and their Maven dependencies.
export async function waitForServerStartup(timeoutMs = DEFAULT_TIMEOUT_MS): Promise<void> {
    const ext = vscode.extensions.getExtension('smithy.smithy-vscode-extension');
    if (!ext) {
        throw new Error('Smithy extension is not installed');
    }
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<never>((_, reject) => {
        timer = globalThis.setTimeout(
            () => reject(new Error(`Timed out after ${timeoutMs} ms waiting for the language server to start`)),
            timeoutMs
        );
    });
    try {
        await Promise.race([ext.activate(), timedOut]);
    } finally {
        clearTimeout(timer);
    }
}

// Waits until the server has published diagnostics for `uri`, even an empty list. Polling
// `languages.getDiagnostics(uri)` can't tell "none yet" from "none", but the no-argument overload
// lists every URI a diagnostic collection has an entry for, including empty ones.
export async function waitForPublishedDiagnostics(uri: Uri): Promise<void> {
    await waitForServerStartup();
    await waitFor(`diagnostics to be published for ${uri.fsPath}`, () =>
        vscode.languages.getDiagnostics().some(([published]) => published.toString() === uri.toString())
    );
}

// Waits until VS Code's workspace watcher, which reports the events the client watches for, reports a
// change in `dir`, the directory a test writes to next. It starts some time after the window opens,
// and can cover subdirectories later than the folder root. Events before then are lost.
export async function waitForWorkspaceWatcher(t: TestContext, dir: Uri): Promise<void> {
    const probeUri = vscode.Uri.joinPath(dir, 'watcher-probe.txt');
    // A glob string, unlike a RelativePattern, starts no watcher of its own, so only the workspace
    // watcher reports the probe.
    const watcher = vscode.workspace.createFileSystemWatcher('**/watcher-probe.txt', false, false, true);
    let watching = false;
    const onEvent = (uri: Uri) => (watching ||= uri.toString() === probeUri.toString());
    watcher.onDidCreate(onEvent);
    watcher.onDidChange(onEvent);
    t.after(() => {
        watcher.dispose();
        rmSync(probeUri.fsPath, { force: true });
    });

    await waitFor(
        `the workspace watcher to report a change in ${dir.fsPath}`,
        () => {
            writeFileSync(probeUri.fsPath, String(Date.now()));
            return watching;
        },
        30_000
    );
}

// Reads the Smithy output channel's log file for this VS Code instance. VS Code writes each session's logs
// to a new timestamped directory under the user data directory (USER_DATA_DIR), so this reads the newest.
// VS Code writes to the file asynchronously, so wait for an expected line with waitFor.
export function readSmithyLog(): string {
    const logs = globSync('logs/*/window1/exthost/smithy.smithy-vscode-extension/Smithy.log', {
        cwd: process.env.USER_DATA_DIR!,
    });
    const newest = logs.sort().at(-1);
    if (!newest) {
        throw new Error(`No Smithy.log under ${process.env.USER_DATA_DIR}`);
    }

    return readFileSync(resolve(process.env.USER_DATA_DIR!, newest), 'utf-8');
}

// Shorter than the default timeout, since the language server is already installed.
export const RESTART_TIMEOUT_MS = 30_000;

// For a restart that resolves latest.release. Longer than the extension's 30-second timeout for
// that lookup, so the installed version it falls back to has time to start.
export const LATEST_RELEASE_TIMEOUT_MS = 60_000;

// Counts language server stops through the diagnostics for `uri`, which must already be published.
// The client clears its diagnostics when the server stops, and the new server publishes them again
// once it starts.
export function trackServerRestarts(uri: Uri) {
    let stops = 0;

    // Whether the listener last saw diagnostics for `uri`. VS Code delays diagnostics change events by
    // up to 50 ms and merges them, so this can lag getDiagnostics(). Tests wait on this, so the
    // listener sees a publish before the next change clears it.
    let published = true;

    // The time at which diagnostics last changed.
    let lastChange = 0;

    const isPublished = () =>
        vscode.languages.getDiagnostics().some(([diagnosticsUri]) => diagnosticsUri.toString() === uri.toString());
    const listener = vscode.languages.onDidChangeDiagnostics(() => {
        lastChange = Date.now();
        if (published && !isPublished()) {
            stops++;
        }
        published = isPublished();
    });

    return {
        get stops() {
            return stops;
        },
        get published() {
            return published;
        },
        get lastChange() {
            return lastChange;
        },

        // Waits until the server has stopped `count` times since `stops` was `since`, and the last
        // server has started.
        async waitForRestarts(since: number, count: number, timeoutMs = RESTART_TIMEOUT_MS) {
            await waitFor(`${count} language server restart(s)`, () => stops >= since + count && published, timeoutMs);
            assert.equal(stops, since + count);
        },

        dispose: () => listener.dispose(),
    };
}

// Test runner entry point for the extension host (runTest.ts sets this file as extensionTestsPath),
// which fails the run if the returned promise rejects. The suite directories come from SUITE_DIRS,
// separated by the platform's path delimiter.
export async function run(): Promise<void> {
    const suiteDirs = process.env.SUITE_DIRS?.split(delimiter).filter(Boolean);
    if (!suiteDirs?.length) {
        throw new Error('SUITE_DIRS is not set');
    }
    const files = suiteDirs.flatMap((dir) => globSync('*.test.ts', { cwd: dir }).map((f) => resolve(dir, f)));
    if (files.length === 0) {
        return;
    }

    // Tests must run inside the extension host to reach the `vscode` API, so they can't use the
    // default per-file child processes.
    const stream = runNodeTests({ files, isolation: 'none', concurrency: false });
    const reporter = new spec();
    // VS Code relays extension host stdout at info level and stderr at error level. runTest.ts sets
    // --log=warn to hide VS Code's own info logs, so the report goes to stderr to stay visible.
    reporter.on('data', (data) => process.stderr.write(data));

    // With isolation 'none', node:test only ends the run once the event loop drains, which never
    // happens in the extension host. Instead, wait until every top-level test has reported its
    // result, then end the reporter so it flushes all output before reporting back. Results
    // (test:pass/test:fail) arrive in report order after test:complete, so they mark the end.
    const annotations: string[] = [];
    const failures = await new Promise<number>((resolve, reject) => {
        let pending = 0;
        let failures = 0;
        reporter.on('end', () => resolve(failures));
        stream.on('error', reject);
        stream.on('data', (event) => {
            if (reporter.writableEnded) {
                return;
            }
            reporter.write(event);
            if (event.type === 'test:enqueue' && event.data.nesting === 0) {
                pending++;
            }
            if (event.type === 'test:pass' || event.type === 'test:fail') {
                // A suite that fails only because its tests failed is already counted through them. Any
                // other suite failure, such as a throwing hook or suite body, is a failure of its own.
                // A test cancelled by its suite's failure is counted through the suite.
                const failureType = event.data.details.error?.failureType;
                if (
                    event.type === 'test:fail' &&
                    failureType !== 'subtestsFailed' &&
                    failureType !== 'cancelledByParent'
                ) {
                    failures++;
                    const file = relative(dirname(import.meta.dirname), event.data.file ?? '').replaceAll('\\', '/');
                    const name = event.data.name.replace(/[%\r\n]/g, encodeURIComponent);
                    annotations.push(`::error file=${file},line=${event.data.line},title=Test failed::${name}\n`);
                }
                if (event.data.nesting === 0 && --pending === 0) {
                    reporter.end();
                }
            }
        });
    });

    // In CI, annotate the run with each failed test, so failures can be listed through the API. Like the
    // report, the annotations go to stderr, and after it, so they start on a line of their own.
    if (process.env.GITHUB_ACTIONS === 'true') {
        process.stderr.write(annotations.join(''));
    }

    if (failures > 0) {
        throw new Error(`${failures} test(s) failed`);
    }
}
