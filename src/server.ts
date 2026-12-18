import { existsSync } from 'fs';
import { posix, win32 } from 'path';
import type { Executable } from 'vscode-languageclient/node';

// What running the language server depends on besides settings. Tests pass in Windows values on any OS.
export interface Environment {
    platform: NodeJS.Platform;
    PATH: string | undefined;
    exists(path: string): boolean;
}

// The environment that the extension runs in.
export function hostEnvironment(): Environment {
    return { platform: process.platform, PATH: process.env.PATH, exists: existsSync };
}

// The command that runs `executable`, the smithy.server.executable setting.
export function executableCommand(executable: string, environment: Environment): Executable {
    if (environment.platform === 'win32' && /\.(bat|cmd)$/i.test(executable)) {
        const { basename, delimiter, join } = win32;

        // cmd.exe expands %~dp0 to the wrong directory for a quoted batch file that it finds on PATH,
        // so run the full path.
        const path =
            basename(executable) === executable
                ? (environment.PATH ?? '')
                      .split(delimiter)
                      .map((dir) => join(dir, executable))
                      .find((file) => environment.exists(file)) ?? executable
                : executable;
        // Node can only run .bat and .cmd files through a shell. Quote the path, which may contain spaces.
        return { command: `"${path}"`, options: { shell: true } };
    }

    return { command: executable };
}

// The java executable under `javaHome`, the smithy.server.javaHome setting.
export function javaExecutablePath(javaHome: string, platform: NodeJS.Platform): string {
    const { join } = platform === 'win32' ? win32 : posix;
    return join(javaHome, 'bin', platform === 'win32' ? 'java.exe' : 'java');
}

// The command that runs a downloaded language server: its launch script, or its main class with
// `javaExecutable` if set.
export function downloadedServerCommand(
    { launchScript, classpath }: { launchScript: string; classpath: string },
    javaExecutable: string | undefined,
    platform: NodeJS.Platform
): Executable {
    if (javaExecutable) {
        // The launch scripts always use the bundled Java runtime, so run the server's main class directly.
        return { command: javaExecutable, args: ['-cp', classpath, 'software.amazon.smithy.lsp.Main'] };
    }

    if (platform === 'win32') {
        // Node can only run .bat files through a shell. Quote the path, which may contain spaces.
        return { command: `"${launchScript}"`, options: { shell: true } };
    }

    return { command: launchScript };
}
