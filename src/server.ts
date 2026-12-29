import type { ChildProcess } from 'node:child_process';
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { posix, win32 } from 'node:path';

import type { Executable } from 'vscode-languageclient/node';

// What running the language server depends on besides settings. Tests pass in Windows values on any OS.
export interface Environment {
    platform: NodeJS.Platform;
    PATH: string | undefined;
    PATHEXT: string | undefined;
    exists(path: string): boolean;
    isFile(path: string): boolean;
    isDirectory(path: string): boolean;
    // Whether `path` is a file that the user can run.
    isExecutable(path: string): boolean;
}

// The environment that the extension runs in.
export function hostEnvironment(): Environment {
    return {
        platform: process.platform,
        PATH: process.env.PATH,
        PATHEXT: process.env.PATHEXT,
        exists: existsSync,
        isFile,
        isDirectory,
        isExecutable,
    };
}

// The directories on PATH. Windows strips quotes from PATH entries.
function pathDirs({ platform, PATH }: Environment): string[] {
    const windows = platform === 'win32';
    const dirs = (PATH ?? '').split(windows ? win32.delimiter : posix.delimiter);
    return windows ? dirs.map((dir) => dir.replace(/^["']|["']$/g, '')) : dirs;
}

// The PATHEXT extensions that the extension can run, in PATHEXT's order.
function pathExtensions({ PATHEXT }: Environment): string[] {
    return (PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
        .toLowerCase()
        .split(';')
        .filter((extension) => /^\.(com|exe|bat|cmd)$/.test(extension));
}

// The file with a PATHEXT extension that a Windows terminal runs for `executable` from `cwd`, or
// undefined if it runs `executable` as given or finds no file. A terminal looks for a name in `cwd`
// and then on PATH. In each directory, it looks for a name or path with a dot as given, and then
// with each PATHEXT extension. A name gives the full path.
function findWithPathExtension(executable: string, cwd: string, environment: Environment): string | undefined {
    const { basename, resolve } = win32;
    const hasExtension = basename(executable).slice(0, -1).includes('.');
    const isName = basename(executable) === executable;
    for (const dir of isName ? ['', ...pathDirs(environment)] : ['']) {
        if (hasExtension && environment.isFile(resolve(cwd, dir, executable))) {
            return undefined;
        }

        for (const extension of pathExtensions(environment)) {
            if (environment.isFile(resolve(cwd, dir, executable + extension))) {
                return isName ? resolve(cwd, dir, executable + extension) : executable + extension;
            }
        }
    }

    return undefined;
}

// Why `executable`, a path or a name on PATH, can't be found as an executable file from `cwd`, or
// undefined if it can. On Windows, it may also omit a PATHEXT extension. Only checks execute
// permission, so the client still reports other reasons it can't spawn the executable.
export function findExecutableProblem(executable: string, cwd: string, environment: Environment): string | undefined {
    const { exists, isFile, isDirectory, isExecutable } = environment;
    const windows = environment.platform === 'win32';
    const { basename, resolve } = windows ? win32 : posix;

    // Windows also looks for a name in the current directory.
    const dirs = basename(executable) === executable ? [...(windows ? [''] : []), ...pathDirs(environment)] : [''];
    // Like spawn on Windows, which ignores PATHEXT: it runs a name as given only if it has an
    // extension, and then tries .com and .exe. executableCommand also finds .bat and .cmd files.
    const hasExtension = basename(executable).slice(0, -1).includes('.');
    const extensions = windows ? [...(hasExtension ? [''] : []), ...pathExtensions(environment), '.com', '.exe'] : [''];

    if (dirs.some((dir) => extensions.some((extension) => isExecutable(resolve(cwd, dir, executable + extension))))) {
        return undefined;
    }
    if (basename(executable) === executable) {
        const found = dirs.some((dir) =>
            extensions.some((extension) => isFile(resolve(cwd, dir, executable + extension)))
        );
        return found ? "isn't executable" : "isn't on PATH";
    }
    if (isDirectory(resolve(cwd, executable))) {
        return 'is a directory';
    }
    return exists(resolve(cwd, executable)) ? "isn't executable" : "doesn't exist";
}

// Whether `path` is a file that the user can run. Like spawn, which skips files without execute
// permission when it searches PATH. Windows has no execute permission.
function isExecutable(path: string): boolean {
    try {
        if (process.platform !== 'win32') {
            accessSync(path, constants.X_OK);
        }
    } catch {
        return false;
    }
    return isFile(path);
}

function isFile(path: string): boolean {
    try {
        return statSync(path).isFile();
    } catch {
        // For example, it doesn't exist, or a PATH directory can't be read.
        return false;
    }
}

function isDirectory(path: string): boolean {
    try {
        return statSync(path).isDirectory();
    } catch {
        return false;
    }
}

// The command that runs `executable`, the smithy.server.executable setting, from `cwd`.
export function executableCommand(executable: string, cwd: string, environment: Environment): Executable {
    // spawn ignores PATHEXT, so it doesn't find a .bat or .cmd file from a name or path without
    // the .bat or .cmd extension.
    const found =
        environment.platform === 'win32'
            ? (findWithPathExtension(executable, cwd, environment) ?? executable)
            : executable;
    if (environment.platform === 'win32' && /\.(bat|cmd)$/i.test(found)) {
        const { basename, join } = win32;

        // cmd.exe expands %~dp0 to the wrong directory for a quoted batch file that it finds on PATH,
        // so run the full path.
        const path =
            basename(found) === found
                ? (pathDirs(environment)
                      .map((dir) => join(dir, found))
                      .find((file) => environment.exists(file)) ?? found)
                : found;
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

// Identifies what starting `server` with `initializationOptions` launches: its command, args, and
// initialization options. For a downloaded server, the command or args include the version, and the
// command is the smithy.server.javaHome Java path if that's set.
export function launchOf(server: Executable, initializationOptions: object): string {
    return JSON.stringify([server.command, server.args, initializationOptions]);
}

// The version to restart the server with after the `changed` settings change: `configuredVersion`
// (smithy.server.version) if it changed, and otherwise `runningVersion`, the running server's
// version if the extension downloaded it, so latest.release isn't resolved again.
export function restartVersion(
    changed: string[],
    configuredVersion: string,
    runningVersion: string | undefined
): string {
    return changed.includes('smithy.server.version') ? configuredVersion : (runningVersion ?? configuredVersion);
}

const STARTUP_OUTPUT_LIMIT = 4096;

// Calls `onExit` with the first few KB of `serverProcess`'s stdout if the process exits before the
// returned function is called. The language client reads stdout as the LSP channel and doesn't log
// it, but the launch scripts and the server write why they couldn't start there.
export function watchStartupOutput(serverProcess: ChildProcess, onExit: (message: string) => void): () => void {
    const chunks: Buffer[] = [];
    let size = 0;
    const onData = (chunk: Buffer) => {
        if (size < STARTUP_OUTPUT_LIMIT) {
            const kept = chunk.subarray(0, STARTUP_OUTPUT_LIMIT - size);
            chunks.push(kept);
            size += kept.length;
        }
    };
    // 'close' fires after stdout ends, unlike 'exit'.
    const onClose = (code: number | null, signal: NodeJS.Signals | null) => {
        const status = code === null ? `signal ${signal}` : `code ${code}`;
        const output = Buffer.concat(chunks).toString().trim();
        onExit(`smithy-language-server exited with ${status} while starting.${output ? ` Output: ${output}` : ''}`);
    };

    serverProcess.stdout?.on('data', onData);
    serverProcess.once('close', onClose);

    return () => {
        serverProcess.stdout?.off('data', onData);
        serverProcess.off('close', onClose);
    };
}

// Clears `serverProcess`'s pid once the process exits. 2 seconds after it stops the server,
// vscode-languageclient 10.1.2 force kills the process tree of the server's pid if a process with
// that pid is running. By then the OS can have given the pid of a server that already exited to
// another process, which Windows does quickly. The client skips a server process without a pid.
// TODO: Remove once the client checks that the server process hasn't exited
// (microsoft/vscode-languageserver-node#1999).
export function clearPidOnExit(serverProcess: ChildProcess): void {
    serverProcess.once('exit', () => Object.defineProperty(serverProcess, 'pid', { value: undefined }));
}
