import * as vscode from 'vscode';

export function getServerDiagnosticsMinimumSeverity(): string | undefined {
    return getConfig('server.diagnostics.minimumSeverity');
}

export function getServerExecutable(): string | undefined {
    return getConfig('server.executable');
}

export function getServerJavaHome(): string | undefined {
    return getConfig('server.javaHome');
}

export function getServerVersion(): string {
    // Fall back to the contributed default if the setting is explicitly set to null.
    return getConfig<string>('server.version') ?? 'latest.release';
}

function getConfig<T>(key: string): T | undefined {
    return vscode.workspace.getConfiguration('smithy').get<T>(key);
}
