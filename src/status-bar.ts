import type { Fallback } from './download-language-server.ts';

export interface VersionStatus {
    text: string;
    detail: string;
    severity: 'information' | 'warning' | 'error';
}

// The language server that's running: the smithy.server.version and smithy.server.executable values it
// was started for, its version if known, and why it runs an installed version instead of the latest
// release, if it does.
export interface RunningServer {
    versionSetting: string;
    executable: string | undefined;
    version: string | undefined;
    fallback?: Fallback;
}

// Returns the language status item's text, detail and severity for `running`, the running language
// server, if any, or else for `configuredVersion` and `configuredExecutable`, the smithy.server.version
// and smithy.server.executable settings. A server keeps running when switching it to other settings
// fails. `stopReason`, if set, is why no server is running. VS Code shows the detail after the text,
// so the detail only adds what the text doesn't say. VS Code also shows the severity's icon in the
// flyout, and colors a pinned item by severity, so only pinned versions and executables get an icon.
export function getVersionStatus(
    configuredVersion: string,
    configuredExecutable?: string,
    running?: RunningServer,
    stopReason?: string
): VersionStatus {
    if (stopReason) {
        let setting: string;
        if (configuredExecutable) {
            setting = ` Using smithy.server.executable (${configuredExecutable}).`;
        } else {
            setting =
                configuredVersion === 'latest.release'
                    ? ' Using the latest release.'
                    : ` Pinned to v${configuredVersion}.`;
        }

        // The detail shows on one line, so end the reason with a period before the setting.
        const reason = /[.!?]$/.test(stopReason) ? stopReason : `${stopReason}.`;
        return {
            text: 'Smithy LS',
            detail: `Not running: ${reason}${setting}`,
            severity: 'error',
        };
    }

    const version = running ? running.versionSetting : configuredVersion;
    const executable = running ? running.executable : configuredExecutable;
    const runningVersion = running?.version;
    const versionSuffix = runningVersion ? ` v${runningVersion}` : '';
    if (executable) {
        return {
            text: `$(gear) Smithy LS${versionSuffix} (executable)`,
            detail: executable,
            severity: 'information',
        };
    }

    const fallback = running?.fallback;
    if (version === 'latest.release' && fallback && runningVersion) {
        // A failed check is retried only after 24 hours, and a failed download on the next start.
        return {
            text: `Smithy LS v${runningVersion}`,
            detail: fallback.latestVersion
                ? `Couldn't download v${fallback.latestVersion}. Reload window to retry.`
                : "Couldn't check for the latest release. The extension checks once every 24 hours.",
            severity: 'warning',
        };
    }

    if (version === 'latest.release') {
        return {
            text: `Smithy LS${versionSuffix} (latest)`,
            detail: '',
            severity: 'information',
        };
    }

    return {
        text: '$(pin) Smithy LS v' + (runningVersion ?? version),
        detail: 'Pinned version',
        severity: 'information',
    };
}
