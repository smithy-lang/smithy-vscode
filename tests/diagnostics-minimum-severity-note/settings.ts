// Lowers smithy.server.diagnostics.minimumSeverity from its default, WARNING, so NOTE events show.
export default function settings() {
    return { 'smithy.server.diagnostics.minimumSeverity': 'NOTE' };
}
