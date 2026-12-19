import * as assert from 'assert';
import { suite, test } from 'node:test';

// DIAG: Fails on purpose, so CI uploads the test logs and annotates the failure.
suite('DIAG', () => {
    test('DIAG: Should fail on purpose, with 100% certainty', () => {
        assert.fail('DIAG');
    });
});
