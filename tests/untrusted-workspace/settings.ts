// Enables workspace trust, which runTests otherwise disables, so the workspace opens in Restricted Mode.
export default function settings() {
    return {
        'security.workspace.trust.enabled': true,
        // Don't ask whether to trust the workspace when it opens.
        'security.workspace.trust.startupPrompt': 'never',
    };
}
