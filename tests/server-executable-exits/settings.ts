import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Points smithy.server.executable at a script that exits right away, so the language server fails to start.
// The script appends a line to the file in SERVER_STARTS_FILE each time it runs, and writes an error
// to stdout, as the language server's launch scripts do when they can't start it.
export default function settings({ testDataPath }: { testDataPath: string }) {
    mkdirSync(installDir(testDataPath), { recursive: true });
    const startsFile = startsFilePath(testDataPath);
    writeFileSync(startsFile, '');

    const executable = resolve(installDir(testDataPath), process.platform === 'win32' ? 'exit.bat' : 'exit');
    const script =
        process.platform === 'win32'
            ? `@echo started>>"${startsFile}"\r\n@echo ERROR: exiting for the test\r\n@exit /b 1\r\n`
            : `#!/bin/sh\necho started >> '${startsFile}'\necho 'ERROR: exiting for the test'\nexit 1\n`;
    writeFileSync(executable, script, { mode: 0o755 });

    return { 'smithy.server.executable': executable };
}

export function env({ testDataPath }: { testDataPath: string }) {
    return { SERVER_STARTS_FILE: startsFilePath(testDataPath) };
}

function installDir(testDataPath: string): string {
    return resolve(testDataPath, 'server-executable-exits');
}

function startsFilePath(testDataPath: string): string {
    return resolve(installDir(testDataPath), 'starts.txt');
}
