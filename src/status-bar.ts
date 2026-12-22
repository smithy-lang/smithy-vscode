export interface VersionStatus {
    text: string;
    tooltip: string;
}

// The language server that's running: the smithy.server.version and smithy.server.executable values it
// was started for, and its version if known.
export interface RunningServer {
    versionSetting: string;
    executable: string | undefined;
    version: string | undefined;
}

// Returns the status bar item's text and tooltip for `running`, the running language server, if any, or
// else for `configuredVersion` and `configuredExecutable`, the smithy.server.version and
// smithy.server.executable settings. A server keeps running when switching it to other settings fails.
export function getVersionStatus(
    configuredVersion: string,
    configuredExecutable?: string,
    running?: RunningServer
): VersionStatus {
    const version = running ? running.versionSetting : configuredVersion;
    const executable = running ? running.executable : configuredExecutable;
    const runningVersion = running?.version;
    const versionSuffix = runningVersion ? ` v${runningVersion}` : '';
    if (executable) {
        return {
            text: `$(gear) Smithy LS${versionSuffix} (executable)`,
            tooltip: runningVersion
                ? `Smithy Language Server: running v${runningVersion} from smithy.server.executable (${executable}).`
                : `Smithy Language Server: using smithy.server.executable (${executable}).`,
        };
    }

    if (version === 'latest.release') {
        return {
            text: `$(check) Smithy LS${versionSuffix} (latest)`,
            tooltip: runningVersion
                ? `Smithy Language Server: using v${runningVersion}, the latest release. Click to pin a version.`
                : 'Smithy Language Server: using the latest release. Click to pin a version.',
        };
    }

    return {
        text: '$(pin) Smithy LS v' + (runningVersion ?? version),
        tooltip: 'Smithy Language Server: pinned to v' + version + '. Click to switch to latest.',
    };
}
