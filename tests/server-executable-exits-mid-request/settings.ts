import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { installRoot, newestInstalledVersion } from '../server-executable/settings.ts';

// Points smithy.server.executable at a script that runs proxy.ts with the newest language server the
// shared run installed. The proxy kills the server when a Run Selector or JAR file contents request arrives.
export default function settings({ testDataPath, userDataDir }: { testDataPath: string; userDataDir: string }) {
    const installDir = resolve(testDataPath, 'server-executable-exits-mid-request');
    mkdirSync(installDir, { recursive: true });
    const node = process.execPath;
    const proxy = resolve(import.meta.dirname, 'proxy.ts');
    const launchScript = resolve(
        installRoot(userDataDir),
        newestInstalledVersion(userDataDir),
        'bin',
        process.platform === 'win32' ? 'smithy-language-server.bat' : 'smithy-language-server'
    );
    const executable = resolve(installDir, process.platform === 'win32' ? 'proxy.bat' : 'proxy');
    const script =
        process.platform === 'win32'
            ? `@"${node}" "${proxy}" "${launchScript}"\r\n`
            : `#!/bin/sh\nexec '${node}' '${proxy}' '${launchScript}'\n`;
    writeFileSync(executable, script, { mode: 0o755 });

    return { 'smithy.server.executable': executable };
}
