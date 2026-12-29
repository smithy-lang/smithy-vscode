import type { ChildProcess } from 'node:child_process';
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { type PlatformPath, posix, win32 } from 'node:path';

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

// How a platform finds the file that a command runs.
interface Platform {
    path: PlatformPath;
    // The directories that a name is looked up in, in order. '' is the working directory.
    searchDirs(environment: Environment): string[];
    // The extensions to try after `executable` in each directory, in order. '' runs it as given.
    extensions(executable: string, environment: Environment): string[];
    // The extensions that spawn tries even when PATHEXT doesn't list them.
    spawnExtensions: string[];
    // Whether Node can only run `file` through a shell. Unset if Node runs every file directly.
    needsShell?(file: string): boolean;
}

const posixPlatform: Platform = {
    path: posix,
    searchDirs: ({ PATH }) => (PATH ?? '').split(posix.delimiter),
    extensions: () => [''],
    spawnExtensions: [],
};

// Like a terminal, which looks for a name in the working directory and then on PATH, and strips
// quotes from PATH entries. In each directory, it looks for a name or path with a dot as given, and
// then with each PATHEXT extension. spawn ignores PATHEXT and tries only .com and .exe, so also try
// those, after the PATHEXT matches in every directory.
const windowsPlatform: Platform = {
    path: win32,
    searchDirs: ({ PATH }) => [
        '',
        ...(PATH ?? '').split(win32.delimiter).map((dir) => dir.replace(/^["']|["']$/g, '')),
    ],
    extensions: (executable, environment) => [
        ...(win32.basename(executable).slice(0, -1).includes('.') ? [''] : []),
        ...pathExtensions(environment),
    ],
    spawnExtensions: ['.com', '.exe'],
    needsShell: (file) => /\.(bat|cmd)$/i.test(file),
};

function platformOf({ platform }: Environment): Platform {
    return platform === 'win32' ? windowsPlatform : posixPlatform;
}

// The PATHEXT extensions that the extension can run, in PATHEXT's order.
function pathExtensions({ PATHEXT }: Environment): string[] {
    return (PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
        .toLowerCase()
        .split(';')
        .filter((extension) => /^\.(com|exe|bat|cmd)$/.test(extension));
}

// The full paths of the files that running `executable`, a path or a name on PATH, from `cwd` may
// run, in the order they're tried.
function candidates(executable: string, cwd: string, environment: Environment): string[] {
    const { path, searchDirs, extensions, spawnExtensions } = platformOf(environment);
    const dirs = path.basename(executable) === executable ? searchDirs(environment) : [''];
    const files = (extensionsToTry: string[]) =>
        dirs.flatMap((dir) => extensionsToTry.map((extension) => path.resolve(cwd, dir, executable + extension)));
    return [...files(extensions(executable, environment)), ...files(spawnExtensions)];
}

// Why `executable`, a path or a name on PATH, can't be found as an executable file from `cwd`, or
// undefined if it can. On Windows, it may also omit a PATHEXT extension. Only checks execute
// permission, so the client still reports other reasons it can't spawn the executable.
export function findExecutableProblem(executable: string, cwd: string, environment: Environment): string | undefined {
    const { exists, isFile, isDirectory, isExecutable } = environment;
    const files = candidates(executable, cwd, environment);
    if (files.some(isExecutable)) {
        return undefined;
    }

    const { basename, resolve } = platformOf(environment).path;
    if (basename(executable) === executable) {
        return files.some(isFile) ? "isn't executable" : "isn't on PATH";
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
    const { needsShell } = platformOf(environment);
    if (!needsShell) {
        return { command: executable };
    }

    const file = candidates(executable, cwd, environment).find(environment.isFile) ?? executable;
    if (needsShell(file)) {
        // Quote the path, which may contain spaces. cmd.exe expands %~dp0 to the wrong directory for a
        // quoted batch file that it finds on PATH, so this is the full path when the file was found.
        return { command: `"${file}"`, options: { shell: true } };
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
