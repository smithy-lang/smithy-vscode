import * as assert from 'node:assert';
import { suite, test } from 'node:test';

import { bugReportUrl, serverVersionField } from './report-issue.ts';

suite('bugReportUrl', () => {
    test('Should fill in the bug report form fields', () => {
        const url = new URL(
            bugReportUrl({
                extensionVersion: '0.12.1',
                serverVersion: '0.12.0 from smithy.server.executable',
                editor: 'Visual Studio Code 1.114.0',
                os: 'win32 x64',
            })
        );

        assert.equal(url.origin + url.pathname, 'https://github.com/smithy-lang/smithy-vscode/issues/new');
        assert.deepStrictEqual(Object.fromEntries(url.searchParams), {
            template: 'bug_report.yml',
            'extension-version': '0.12.1',
            'server-version': '0.12.0 from smithy.server.executable',
            editor: 'Visual Studio Code 1.114.0',
            os: 'win32 x64',
        });
    });
});

suite('serverVersionField', () => {
    const executable = '/opt/lsp/bin/smithy-language-server';

    test('Should show that the latest release is not running if no server started', () => {
        assert.equal(serverVersionField('latest.release'), 'not running (latest release)');
    });

    test('Should show that a pinned version is not running if no server started', () => {
        assert.equal(serverVersionField('0.11.0'), 'not running (pinned to 0.11.0)');
    });

    test("Should leave out a pinned version that doesn't look like a version", () => {
        assert.equal(serverVersionField('0.12.0&editor=x'), 'not running (pinned version)');
    });

    test('Should show that the executable is not running without its path if no server started', () => {
        assert.equal(serverVersionField('latest.release', executable), 'not running (smithy.server.executable)');
    });

    test('Should show the version of a downloaded server', () => {
        assert.equal(
            serverVersionField('latest.release', undefined, { version: '0.12.0', executable: undefined }),
            '0.12.0'
        );
    });

    test('Should show the version of the executable without its path', () => {
        assert.equal(
            serverVersionField('latest.release', executable, { version: '0.12.0', executable }),
            '0.12.0 from smithy.server.executable'
        );
    });

    test("Should show the executable without its path if its server doesn't report its version", () => {
        assert.equal(
            serverVersionField('latest.release', executable, { version: undefined, executable }),
            'smithy.server.executable'
        );
    });
});
