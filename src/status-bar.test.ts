import * as assert from 'node:assert';
import { suite, test } from 'node:test';

import { getVersionStatus } from './status-bar.ts';

suite('getVersionStatus', () => {
    const executable = '/opt/lsp/bin/smithy-language-server';
    const runningLatest = { versionSetting: 'latest.release', executable: undefined, version: '0.12.0' };
    const runningPinned = { versionSetting: '0.11.0', executable: undefined, version: '0.11.0' };
    const runningExecutable = { versionSetting: 'latest.release', executable, version: '0.12.0' };
    // The latest release runs an installed version after checking for or downloading the latest release failed.
    const runningAfterFailedCheck = { ...runningLatest, version: '0.11.0', fallback: {} };
    const runningAfterFailedDownload = { ...runningLatest, version: '0.11.0', fallback: { latestVersion: '0.12.0' } };

    test('Should show the latest release', () => {
        assert.deepStrictEqual(getVersionStatus('latest.release'), {
            text: '$(check) Smithy LS (latest)',
            tooltip: 'Smithy Language Server: using the latest release. Click to pin a version.',
        });
    });

    test('Should show a pinned version', () => {
        assert.deepStrictEqual(getVersionStatus('0.11.0'), {
            text: '$(pin) Smithy LS v0.11.0',
            tooltip: 'Smithy Language Server: pinned to v0.11.0. Click to switch to latest.',
        });
    });

    test('Should show the running version of the latest release', () => {
        assert.deepStrictEqual(getVersionStatus('latest.release', undefined, runningLatest), {
            text: '$(check) Smithy LS v0.12.0 (latest)',
            tooltip: 'Smithy Language Server: using v0.12.0, the latest release. Click to pin a version.',
        });
    });

    test('Should show the running version of the executable', () => {
        assert.deepStrictEqual(getVersionStatus('latest.release', executable, runningExecutable), {
            text: '$(gear) Smithy LS v0.12.0 (executable)',
            tooltip:
                'Smithy Language Server: running v0.12.0 from smithy.server.executable (/opt/lsp/bin/smithy-language-server).',
        });
    });

    test('Should show the executable before its server starts', () => {
        assert.deepStrictEqual(getVersionStatus('0.11.0', executable), {
            text: '$(gear) Smithy LS (executable)',
            tooltip: 'Smithy Language Server: using smithy.server.executable (/opt/lsp/bin/smithy-language-server).',
        });
    });

    test('Should show the pinned version that is running while switching to the latest release', () => {
        assert.deepStrictEqual(getVersionStatus('latest.release', undefined, runningPinned), {
            text: '$(pin) Smithy LS v0.11.0',
            tooltip: 'Smithy Language Server: pinned to v0.11.0. Click to switch to latest.',
        });
    });

    test('Should show the latest release that is running while switching to a pinned version', () => {
        assert.deepStrictEqual(getVersionStatus('0.10.0', undefined, runningLatest), {
            text: '$(check) Smithy LS v0.12.0 (latest)',
            tooltip: 'Smithy Language Server: using v0.12.0, the latest release. Click to pin a version.',
        });
    });

    test('Should show the downloaded server that is running while switching to an executable', () => {
        assert.deepStrictEqual(getVersionStatus('latest.release', executable, runningLatest), {
            text: '$(check) Smithy LS v0.12.0 (latest)',
            tooltip: 'Smithy Language Server: using v0.12.0, the latest release. Click to pin a version.',
        });
    });

    test("Should show the installed version that is running when the latest release couldn't be checked", () => {
        assert.deepStrictEqual(getVersionStatus('latest.release', undefined, runningAfterFailedCheck), {
            text: '$(warning) Smithy LS v0.11.0',
            tooltip:
                "Smithy Language Server: couldn't check for the latest release, using installed v0.11.0. The extension checks once every 24 hours. Click to pin a version.",
        });
    });

    test("Should show the installed version that is running when the latest release couldn't be downloaded", () => {
        assert.deepStrictEqual(getVersionStatus('latest.release', undefined, runningAfterFailedDownload), {
            text: '$(warning) Smithy LS v0.11.0',
            tooltip:
                "Smithy Language Server: couldn't download v0.12.0, using installed v0.11.0. Reload window to retry. Click to pin a version.",
        });
    });

    test('Should show why the latest release is not running', () => {
        assert.deepStrictEqual(getVersionStatus('latest.release', undefined, undefined, 'fetch failed'), {
            text: '$(error) Smithy LS',
            tooltip:
                "Smithy Language Server isn't running: fetch failed\nUsing the latest release. Click to pin a version.",
        });
    });

    test('Should show why a pinned version is not running', () => {
        assert.deepStrictEqual(getVersionStatus('9.9.9', undefined, undefined, 'responded with 404'), {
            text: '$(error) Smithy LS',
            tooltip:
                "Smithy Language Server isn't running: responded with 404\nPinned to v9.9.9. Click to switch to latest.",
        });
    });

    test('Should show why the executable is not running', () => {
        assert.deepStrictEqual(getVersionStatus('latest.release', executable, undefined, 'exited'), {
            text: '$(error) Smithy LS',
            tooltip:
                "Smithy Language Server isn't running: exited\nUsing smithy.server.executable (/opt/lsp/bin/smithy-language-server).",
        });
    });

    test('Should show why the server that was running stopped', () => {
        assert.deepStrictEqual(getVersionStatus('latest.release', undefined, runningLatest, 'crashed'), {
            text: '$(error) Smithy LS',
            tooltip: "Smithy Language Server isn't running: crashed\nUsing the latest release. Click to pin a version.",
        });
    });
});
