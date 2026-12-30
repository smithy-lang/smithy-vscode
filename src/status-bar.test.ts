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
            text: 'Smithy LS (latest)',
            detail: '',
            severity: 'information',
        });
    });

    test('Should show a pinned version', () => {
        assert.deepStrictEqual(getVersionStatus('0.11.0'), {
            text: '$(pin) Smithy LS v0.11.0',
            detail: 'Pinned version',
            severity: 'information',
        });
    });

    test('Should show the running version of the latest release', () => {
        assert.deepStrictEqual(getVersionStatus('latest.release', undefined, runningLatest), {
            text: 'Smithy LS v0.12.0 (latest)',
            detail: '',
            severity: 'information',
        });
    });

    test('Should show the running version of the executable', () => {
        assert.deepStrictEqual(getVersionStatus('latest.release', executable, runningExecutable), {
            text: '$(gear) Smithy LS v0.12.0 (executable)',
            detail: '/opt/lsp/bin/smithy-language-server',
            severity: 'information',
        });
    });

    test('Should show the executable before its server starts', () => {
        assert.deepStrictEqual(getVersionStatus('0.11.0', executable), {
            text: '$(gear) Smithy LS (executable)',
            detail: '/opt/lsp/bin/smithy-language-server',
            severity: 'information',
        });
    });

    test('Should show the pinned version that is running while switching to the latest release', () => {
        assert.deepStrictEqual(getVersionStatus('latest.release', undefined, runningPinned), {
            text: '$(pin) Smithy LS v0.11.0',
            detail: 'Pinned version',
            severity: 'information',
        });
    });

    test('Should show the latest release that is running while switching to a pinned version', () => {
        assert.deepStrictEqual(getVersionStatus('0.10.0', undefined, runningLatest), {
            text: 'Smithy LS v0.12.0 (latest)',
            detail: '',
            severity: 'information',
        });
    });

    test('Should show the downloaded server that is running while switching to an executable', () => {
        assert.deepStrictEqual(getVersionStatus('latest.release', executable, runningLatest), {
            text: 'Smithy LS v0.12.0 (latest)',
            detail: '',
            severity: 'information',
        });
    });

    test("Should show the installed version that is running when the latest release couldn't be checked", () => {
        assert.deepStrictEqual(getVersionStatus('latest.release', undefined, runningAfterFailedCheck), {
            text: 'Smithy LS v0.11.0',
            detail: "Couldn't check for the latest release. The extension checks once every 24 hours.",
            severity: 'warning',
        });
    });

    test("Should show the installed version that is running when the latest release couldn't be downloaded", () => {
        assert.deepStrictEqual(getVersionStatus('latest.release', undefined, runningAfterFailedDownload), {
            text: 'Smithy LS v0.11.0',
            detail: "Couldn't download v0.12.0. Reload window to retry.",
            severity: 'warning',
        });
    });

    test('Should show why the latest release is not running', () => {
        assert.deepStrictEqual(getVersionStatus('latest.release', undefined, undefined, 'fetch failed'), {
            text: 'Smithy LS',
            detail: 'Not running: fetch failed. Using the latest release.',
            severity: 'error',
        });
    });

    test('Should show why a pinned version is not running', () => {
        assert.deepStrictEqual(getVersionStatus('9.9.9', undefined, undefined, 'responded with 404'), {
            text: 'Smithy LS',
            detail: 'Not running: responded with 404. Pinned to v9.9.9.',
            severity: 'error',
        });
    });

    test('Should show why the executable is not running', () => {
        assert.deepStrictEqual(getVersionStatus('latest.release', executable, undefined, 'exited'), {
            text: 'Smithy LS',
            detail: 'Not running: exited. Using smithy.server.executable (/opt/lsp/bin/smithy-language-server).',
            severity: 'error',
        });
    });

    test('Should show why the server that was running stopped', () => {
        assert.deepStrictEqual(getVersionStatus('latest.release', undefined, runningLatest, 'crashed'), {
            text: 'Smithy LS',
            detail: 'Not running: crashed. Using the latest release.',
            severity: 'error',
        });
    });

    test('Should not add a period after a reason that ends with one', () => {
        assert.deepStrictEqual(
            getVersionStatus('latest.release', undefined, undefined, 'smithy-language-server stopped.'),
            {
                text: 'Smithy LS',
                detail: 'Not running: smithy-language-server stopped. Using the latest release.',
                severity: 'error',
            }
        );
    });
});
