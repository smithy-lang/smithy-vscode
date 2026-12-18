export interface VersionStatus {
    text: string;
    tooltip: string;
}

// Returns the status bar item's text and tooltip for `version`, the smithy.server.version setting.
export function getVersionStatus(version: string): VersionStatus {
    if (version === 'latest.release') {
        return {
            text: '$(check) Smithy LS (latest)',
            tooltip: 'Smithy Language Server: using the latest release. Click to pin a version.',
        };
    }

    return {
        text: '$(pin) Smithy LS v' + version,
        tooltip: 'Smithy Language Server: pinned to v' + version + '. Click to switch to latest.',
    };
}
