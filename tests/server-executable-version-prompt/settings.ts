import { resolve } from 'node:path';

import { installRoot, newestInstalledVersion } from '../server-executable/settings.ts';

// Starts with neither smithy.server.executable nor smithy.server.version set, so the extension
// shows its version policy prompts before a test sets smithy.server.executable.
export default function settings() {
    return {};
}

// Passes the newest language server installed by the shared run, so tests can point
// smithy.server.executable at a working launch script once a prompt is open.
export function env({ userDataDir }: { userDataDir: string }) {
    return {
        SERVER_EXECUTABLE: resolve(
            installRoot(userDataDir),
            newestInstalledVersion(userDataDir),
            'bin',
            process.platform === 'win32' ? 'smithy-language-server.bat' : 'smithy-language-server'
        ),
    };
}
