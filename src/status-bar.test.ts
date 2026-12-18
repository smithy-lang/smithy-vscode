import { suite, test } from 'node:test';
import * as assert from 'assert';
import { getVersionStatus } from './status-bar.ts';

suite('getVersionStatus', () => {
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
});
