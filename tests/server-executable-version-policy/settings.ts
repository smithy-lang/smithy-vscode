import { resolve } from 'node:path';

import { installRoot, newestInstalledVersion } from '../server-executable/settings.ts';

// Points smithy.server.executable at the newest language server the shared run installed.
export default function settings({ userDataDir }: { userDataDir: string }) {
    return {
        'smithy.server.executable': resolve(
            installRoot(userDataDir),
            newestInstalledVersion(userDataDir),
            'bin',
            process.platform === 'win32' ? 'smithy-language-server.bat' : 'smithy-language-server'
        ),
    };
}
