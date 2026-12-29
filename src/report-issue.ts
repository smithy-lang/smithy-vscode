const BUG_REPORT_URL = 'https://github.com/smithy-lang/smithy-vscode/issues/new';

// The bug report form's fields, by id in .github/ISSUE_TEMPLATE/bug_report.yml.
export interface BugReportFields {
    extensionVersion: string;
    serverVersion: string;
    editor: string;
    os: string;
}

// Returns the URL of the bug report form with `fields` filled in.
export function bugReportUrl(fields: BugReportFields): string {
    const query = new URLSearchParams({
        template: 'bug_report.yml',
        'extension-version': fields.extensionVersion,
        'server-version': fields.serverVersion,
        editor: fields.editor,
        os: fields.os,
    });

    return `${BUG_REPORT_URL}?${query.toString()}`;
}

// Returns the form's language server version for `server`, the language server that last started, if any:
// its version if known, and whether it runs smithy.server.executable. If none started, says so, and says
// which server `configuredVersion` and `configuredExecutable`, the smithy.server.version and
// smithy.server.executable settings, select. Leaves out the executable's path, which can contain the
// user's name, and which VS Code doesn't open intact if it contains &, # or +.
export function serverVersionField(
    configuredVersion: string,
    configuredExecutable?: string,
    server?: { version: string | undefined; executable: string | undefined }
): string {
    if (!server) {
        if (configuredExecutable) {
            return 'not running (smithy.server.executable)';
        }

        if (configuredVersion === 'latest.release') {
            return 'not running (latest release)';
        }

        // Like the executable's path, a setting that doesn't look like a version could break the URL.
        return /^[\w.-]+$/.test(configuredVersion)
            ? `not running (pinned to ${configuredVersion})`
            : 'not running (pinned version)';
    }

    if (server.executable) {
        return server.version ? `${server.version} from smithy.server.executable` : 'smithy.server.executable';
    }

    return server.version ?? '';
}
