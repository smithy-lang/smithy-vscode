import * as assert from 'node:assert';
import { cpSync, readdirSync, rmSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { after, before, mock, suite, test } from 'node:test';

import type { DocumentSelector, LanguageStatusItem, LogOutputChannel } from 'vscode';

import { readSmithyLog, RESTART_TIMEOUT_MS, vscode, waitFor } from '../helper.ts';

suite('server-version-download-fails', function () {
    // The Smithy output channel and the language status item, which the extension creates when the first
    // test activates it, and every text the extension has set on the item.
    let smithyChannel: LogOutputChannel | undefined;
    let statusItem: LanguageStatusItem | undefined;
    const statusTexts: string[] = [];

    // Waits for the language status item to show the version of a downloaded server running for
    // latest.release, in a text set after the first `since` texts.
    const waitForLatestReleaseStatus = (since: number) =>
        waitFor(
            'the language status item to show the version running for latest.release',
            () => statusTexts.slice(since).some((text) => text.startsWith('Smithy LS v')),
            RESTART_TIMEOUT_MS
        );

    // The newest installed version, which latest.release falls back to, and its directory.
    function newestInstalled(): { version: string; installDir: string } {
        const installRoot = resolve(
            process.env.USER_DATA_DIR!,
            'User',
            'globalStorage',
            'smithy.smithy-vscode-extension',
            'language-server'
        );
        const version = readdirSync(installRoot)
            .filter((name) => /^\d+\.\d+\.\d+$/.test(name))
            .sort(new Intl.Collator('en', { numeric: true }).compare)
            .at(-1);
        assert.ok(version, `no language server installed in ${installRoot}`);

        return { version, installDir: resolve(installRoot, version) };
    }

    before(() => {
        const createOutputChannel = vscode.window.createOutputChannel;
        mock.method(vscode.window, 'createOutputChannel', (name: string, options: { log: true }) => {
            const channel = createOutputChannel(name, options);
            if (name === 'Smithy') {
                smithyChannel = channel;
            }
            return channel;
        });

        const createLanguageStatusItem = vscode.languages.createLanguageStatusItem;
        mock.method(vscode.languages, 'createLanguageStatusItem', (id: string, selector: DocumentSelector) => {
            const item = createLanguageStatusItem(id, selector);
            statusItem = item;
            return new Proxy(item, {
                get: (target, property) => {
                    const value: unknown = Reflect.get(target, property);
                    return typeof value === 'function' ? value.bind(target) : value;
                },
                set: (target, property, value) => {
                    if (property === 'text') {
                        statusTexts.push(value);
                    }
                    return Reflect.set(target, property, value);
                },
            });
        });
    });

    after(() => mock.restoreAll());

    test("Should show an error with a Retry button when the language server can't be downloaded", async (t) => {
        const checksumsUrl =
            'https://github.com/smithy-lang/smithy-language-server/releases/download/0.99.0/checksums_sha256.txt';

        // Restored automatically when the test finishes.
        const fetch = globalThis.fetch;
        const requested = t.mock.fn();
        t.mock.method(globalThis, 'fetch', (input: string | URL | Request, init?: RequestInit) => {
            if ((input instanceof Request ? input.url : input.toString()) === checksumsUrl) {
                requested();
            }
            return fetch(input, init);
        });
        let shown = 0;
        const showErrorMessage = t.mock.method(vscode.window, 'showErrorMessage', async () =>
            ++shown === 1 ? 'Retry' : undefined
        );

        const ext = vscode.extensions.getExtension('smithy.smithy-vscode-extension');
        assert.ok(ext);
        assert.ok(!ext.isActive);
        await assert.rejects(
            async () => ext.activate(),
            /smithy-language-server 0\.99\.0 has no GitHub release \(404 Not Found\)/
        );
        await waitFor('the retry to fail', () => showErrorMessage.mock.callCount() === 2, RESTART_TIMEOUT_MS);

        const error =
            "Couldn't download Smithy Language Server 0.99.0: smithy-language-server 0.99.0 has no GitHub release (404 Not Found)";
        assert.deepEqual(
            showErrorMessage.mock.calls.map((call) => call.arguments),
            [
                [error, 'Retry', 'Show Output'],
                [error, 'Retry', 'Show Output'],
            ]
        );
        assert.equal(requested.mock.callCount(), 2);
        await waitFor(
            'the download error in the Smithy log',
            () => readSmithyLog().includes(`${checksumsUrl} responded with 404: Not Found`),
            RESTART_TIMEOUT_MS
        );
    });

    test("Should show an error in the language status item when the language server can't be downloaded", () => {
        assert.ok(statusItem);
        assert.deepEqual(
            {
                id: statusItem.id,
                selector: statusItem.selector,
                name: statusItem.name,
                command: statusItem.command,
                text: statusItem.text,
                detail: statusItem.detail,
                severity: statusItem.severity,
            },
            {
                id: 'smithy.server',
                selector: [
                    { language: 'smithy' },
                    { scheme: 'smithyjar' },
                    { pattern: '**/{smithy-build,.smithy-project}.json' },
                ],
                name: 'Smithy Language Server',
                command: { command: 'smithy.toggleVersionPolicy', title: 'Change Version' },
                text: 'Smithy LS',
                detail: 'Not running: smithy-language-server 0.99.0 has no GitHub release (404 Not Found). Pinned to v0.99.0.',
                severity: vscode.LanguageStatusSeverity.Error,
            }
        );
    });

    test('Should show the Smithy output channel when Show Output is clicked after a failed download', async (t) => {
        assert.ok(smithyChannel);

        // Restored automatically when the test finishes.
        const show = t.mock.method(smithyChannel, 'show');
        t.mock.method(vscode.window, 'showErrorMessage', async () => 'Show Output');

        await vscode.workspace
            .getConfiguration('smithy')
            .update('server.version', '0.99.1', vscode.ConfigurationTarget.Global);
        await waitFor('the Smithy output channel to be shown', () => show.mock.callCount() === 1, RESTART_TIMEOUT_MS);
    });

    test("Should show a warning after switching to the latest release when it can't be checked", async (t) => {
        const installed = newestInstalled().version;

        // Starts the installed version without a fallback, so switching to latest.release falls back to the
        // running server without restarting it. The item shows the pinned version once the start begins,
        // and the switch waits for the start to finish.
        const pinned = statusTexts.length;
        await vscode.workspace
            .getConfiguration('smithy')
            .update('server.version', installed, vscode.ConfigurationTarget.Global);
        await waitFor(
            `the language status item to show v${installed}`,
            () => statusTexts.slice(pinned).includes(`$(pin) Smithy LS v${installed}`),
            RESTART_TIMEOUT_MS
        );

        // Restored automatically when the test finishes.
        const fetch = globalThis.fetch;
        t.mock.method(globalThis, 'fetch', (input: string | URL | Request, init?: RequestInit) =>
            (input instanceof Request ? input.url : input.toString()).endsWith('/releases/latest/download/VERSION')
                ? Promise.resolve(new Response('', { status: 503, statusText: 'Service Unavailable' }))
                : fetch(input, init)
        );

        const latest = statusTexts.length;
        await vscode.workspace
            .getConfiguration('smithy')
            .update('server.version', undefined, vscode.ConfigurationTarget.Global);
        await waitForLatestReleaseStatus(latest);

        assert.ok(statusItem);
        assert.deepEqual(
            { text: statusItem.text, detail: statusItem.detail, severity: statusItem.severity },
            {
                text: `Smithy LS v${installed}`,
                detail: "Couldn't check for the latest release. The extension checks once every 24 hours.",
                severity: vscode.LanguageStatusSeverity.Warning,
            }
        );
    });

    test('Should keep the warning after a restart for another setting', async () => {
        assert.ok(statusItem);
        const { text, detail, severity } = statusItem;
        assert.equal(severity, vscode.LanguageStatusSeverity.Warning);

        const restarted = statusTexts.length;
        await vscode.workspace
            .getConfiguration('smithy')
            .update('server.diagnostics.minimumSeverity', 'NOTE', vscode.ConfigurationTarget.Global);
        await waitForLatestReleaseStatus(restarted);

        assert.deepEqual(
            { text: statusItem.text, detail: statusItem.detail, severity: statusItem.severity },
            { text, detail, severity }
        );
    });

    test("Should hide Change Version while smithy.server.executable is set, and show a warning after removing it when the latest release can't be checked", async (t) => {
        assert.ok(statusItem);
        const { version: installed, installDir } = newestInstalled();

        // A copy outside the install directory, so the executable's launch differs from the downloaded
        // server's, and removing the setting restarts the server.
        const copy = resolve(process.env.USER_DATA_DIR!, 'server-executable');
        rmSync(copy, { recursive: true, force: true });
        cpSync(installDir, copy, {
            recursive: true,
            // Skip the extension's markers for running servers.
            filter: (source) => !basename(source).startsWith('.in-use-'),
        });
        t.after(() => rmSync(copy, { recursive: true, force: true }));

        // Starts the executable from a pinned version, so the executable's server has no fallback.
        const pinned = statusTexts.length;
        await vscode.workspace
            .getConfiguration('smithy')
            .update('server.version', installed, vscode.ConfigurationTarget.Global);
        await waitFor(
            `the language status item to show v${installed}`,
            () => statusTexts.slice(pinned).includes(`$(pin) Smithy LS v${installed}`),
            RESTART_TIMEOUT_MS
        );

        const executable = resolve(
            copy,
            'bin',
            process.platform === 'win32' ? 'smithy-language-server.bat' : 'smithy-language-server'
        );
        const started = statusTexts.length;
        await vscode.workspace
            .getConfiguration('smithy')
            .update('server.executable', executable, vscode.ConfigurationTarget.Global);
        await waitFor(
            'the language status item to show the executable running',
            () => statusTexts.slice(started).some((text) => text.startsWith('$(gear) Smithy LS v')),
            RESTART_TIMEOUT_MS
        );
        assert.equal(statusItem.command, undefined);

        // The executable keeps running for latest.release. Wait for that before removing the executable,
        // which otherwise restarts with both settings changed. The language status item doesn't change, so
        // wait for the log.
        const alreadyRunning = 'smithy-language-server is already running, not restarting it';
        const count = () => readSmithyLog().split(alreadyRunning).length;
        const logged = count();
        await vscode.workspace
            .getConfiguration('smithy')
            .update('server.version', undefined, vscode.ConfigurationTarget.Global);
        await waitFor('the executable to keep running', () => count() > logged, RESTART_TIMEOUT_MS);

        // The switch test's check failed less than 24 hours ago, so latest.release falls back without
        // checking again.
        const removed = statusTexts.length;
        await vscode.workspace
            .getConfiguration('smithy')
            .update('server.executable', undefined, vscode.ConfigurationTarget.Global);
        await waitForLatestReleaseStatus(removed);

        assert.deepEqual(
            {
                text: statusItem.text,
                detail: statusItem.detail,
                severity: statusItem.severity,
                command: statusItem.command,
            },
            {
                text: `Smithy LS v${installed}`,
                detail: "Couldn't check for the latest release. The extension checks once every 24 hours.",
                severity: vscode.LanguageStatusSeverity.Warning,
                command: { command: 'smithy.toggleVersionPolicy', title: 'Change Version' },
            }
        );
    });
});
