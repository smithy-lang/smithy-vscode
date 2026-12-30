# Smithy VSCode Extension Changelog

## next

- **Breaking:** Changed the language server status bar item to a language status item, which VS Code shows under the `{}` indicator next to the language mode only while a `.smithy`, `smithy-build.json` or `.smithy-project.json` file is the active editor. Its text drops the `$(check)`, `$(warning)` and `$(error)` icons, for example `Smithy LS v0.11.0 (latest)`, since VS Code shows the item's severity with its own icon. A link runs `Smithy: Change Language Server Version`, except while `smithy.server.executable` is set. It says what the command does: "Pin a Version" when `smithy.server.version` is `latest.release`, and "Use Latest" when it's pinned. Instead of the tooltip, the flyout shows a short detail after the text with what the text doesn't say, such as `Not running: fetch failed. Using the latest release.` When no server is running, the item and the `{}` indicator show an error, and when `latest.release` runs an older installed version, a warning. A pinned item shows these in the status bar's error and warning colors. You can pin it to the status bar from the `{}` flyout, where it also shows only for those files [#384](https://github.com/smithy-lang/smithy-vscode/pull/384)

## 0.12.2 (2026-12-30)

- Changed the extension to log smithy-language-server's process ID when the server starts and when it exits, for example `Started smithy-language-server with PID 1234` and `smithy-language-server with PID 1234 exited`. For a `.bat` or `.cmd` server on Windows, such as smithy-language-server's launch script, this is the process ID of the `cmd.exe` that runs it [#363](https://github.com/smithy-lang/smithy-vscode/pull/363)
- Added the `Smithy: Report Issue` command, which opens the bug report form on GitHub with the extension version, the language server version, the editor and its version, and the operating system and architecture filled in [#368](https://github.com/smithy-lang/smithy-vscode/pull/368)
- Fixed the language server status bar item showing `$(check) Smithy LS v<version> (latest)` when `smithy.server.version` is `latest.release` and the extension runs the newest installed version because it couldn't check for or download the latest release. It now shows `$(warning) Smithy LS v<version>`, and its tooltip says whether the check or the download failed [#352](https://github.com/smithy-lang/smithy-vscode/pull/352)
- Fixed the language server status bar item and the version picker not changing the version when workspace settings set `smithy.server.version`. They changed only the user setting, which the workspace setting overrides. They now change the workspace setting [#354](https://github.com/smithy-lang/smithy-vscode/pull/354)
- Fixed the extension rejecting `smithy.server.executable` on Windows when it is a name or path without an extension, such as `smithy-language-server`, and the file is a `.bat` or `.cmd` file, such as smithy-language-server's launch script. For a name, it showed `smithy.server.executable is set to smithy-language-server, but it isn't on PATH.`, and for a path, that it doesn't exist or isn't executable. The extension now tries the `PATHEXT` extensions like a terminal [#355](https://github.com/smithy-lang/smithy-vscode/pull/355)
- Fixed `Smithy: Run Selector` and opening files from dependency JARs showing `Pending response rejected since connection got disposed` when the language server exits before it responds. They now show `Smithy Language Server stopped before it responded. Try again.` [#358](https://github.com/smithy-lang/smithy-vscode/pull/358)
- Fixed stopping or restarting the language server force killing a process that isn't the language server. 2 seconds after the language client stopped the server, it force killed the process that had the server's process ID. When the server had already exited and the operating system had given its process ID to another process, that process was killed instead. Windows reuses process IDs quickly, so, for example, the language server of another VS Code window could exit with code 1 and no output while starting. The language client now force kills only a server that hasn't exited [#363](https://github.com/smithy-lang/smithy-vscode/pull/363)
- Fixed `Smithy: Run Selector` and opening files from dependency JARs never finishing, with no message, when the language server exits while the extension writes to it. The language client then shut down without handling the server's exit, so it didn't fail the pending request or restart the server. They now show `Smithy Language Server stopped before it responded. Try again.`, and the server restarts [#364](https://github.com/smithy-lang/smithy-vscode/pull/364)
- Fixed the extension rejecting `smithy.server.executable` on Windows when it is a name or path with a dot, such as `smithy-language-server-0.11.0`, and the file is a `.bat` or `.cmd` file, such as `smithy-language-server-0.11.0.bat`. For a name, it showed `smithy.server.executable is set to smithy-language-server-0.11.0, but it isn't on PATH.`, and for a path, that it doesn't exist. Like a terminal, the extension now looks for the name as given and then tries the `PATHEXT` extensions [#365](https://github.com/smithy-lang/smithy-vscode/pull/365)
- Fixed `Smithy: Run Selector` filling the input with `Enter selector expression` until a selector has run, so pressing Enter without typing ran that text as a selector. The input now starts empty, with `Enter selector expression` as a placeholder [#376](https://github.com/smithy-lang/smithy-vscode/pull/376)
- Fixed the language server status bar item and `Smithy: Change Language Server Version` changing `smithy.server.version` when `smithy.server.executable` is set, although the setting is then ignored. With no pinned version, they opened the version picker and pinned the picked version, and with a pinned version, they removed the pin. The server kept running and no message was shown. They now show `smithy.server.version is ignored while smithy.server.executable is set.` and leave the setting unchanged. The extension also no longer asks whether to use the latest Smithy Language Server or pin a version on its first activation when `smithy.server.executable` is set. It asks on the first activation without it [#379](https://github.com/smithy-lang/smithy-vscode/pull/379)

## 0.12.1 (2026-12-28)

- Changed the extension to log smithy-language-server's stdout when the server exits before it answers `initialize`, for example `ERROR: The directory ... does not contain a valid Java runtime for your platform.` from the launch script. The Smithy output channel already showed the server's stderr and exit code [#327](https://github.com/smithy-lang/smithy-vscode/pull/327)
- Changed the language server status bar item to show the version that's running. smithy-language-server 0.11.0 and later report their version, which the status bar also shows for `smithy.server.executable`. For older servers, it shows the downloaded version [#338](https://github.com/smithy-lang/smithy-vscode/pull/338)
- Changed the version picker to list the versions it last fetched right away, instead of showing `Fetching available versions...` each time it opens. It fetches the releases feed again in the background, so the next time it opens it lists newer releases. It still waits for the feed when it has no stored versions, such as the first time it opens. This also applies to the "Pin a version" and "Pick a version" buttons [#347](https://github.com/smithy-lang/smithy-vscode/pull/347)
- Changed the extension to check for the latest smithy-language-server release once every 24 hours and after each extension update, instead of every time it starts or restarts the server with `smithy.server.version` set to `latest.release`. In between, it uses the version it last found, or the newest installed version if the check failed, so the server no longer starts up to 30 seconds late each time GitHub doesn't respond. A new release can take up to 24 hours to be picked up. To use it sooner, pin it from the version picker. After you pin a release newer than the one the extension last found, switching back to `latest.release` checks again instead of returning to the older release [#349](https://github.com/smithy-lang/smithy-vscode/pull/349)
- Changed language server download errors to leave out the request URL. For example, `Couldn't switch Smithy Language Server to 9.9.9: https://github.com/smithy-lang/smithy-language-server/releases/download/9.9.9/checksums_sha256.txt responded with 404: Not Found` is now `Couldn't switch Smithy Language Server to 9.9.9: smithy-language-server 9.9.9 has no GitHub release (404 Not Found)`. Other failed requests show `GitHub responded with {status}`, such as `Couldn't switch Smithy Language Server to 9.9.9: GitHub responded with 503 Service Unavailable`. The Smithy output channel still logs the URL [#351](https://github.com/smithy-lang/smithy-vscode/pull/351)
- Added the error `Couldn't download Smithy Language Server {version}: {error}` when the extension can't download smithy-language-server, has no installed version to fall back to, and no server is running. Before, a failed download while activating appeared only in the extension host log. This error, `Couldn't switch Smithy Language Server to {version}: {error}` and `Couldn't restart Smithy Language Server: {error}` have Retry and Show Output buttons [#340](https://github.com/smithy-lang/smithy-vscode/pull/340)
- Fixed the language server status bar item showing `$(check) Smithy LS (latest)` or `$(pin) Smithy LS v<version>` when no server is running, for example after the download fails, after the server fails to start, or after it crashes 5 times in 3 minutes and isn't restarted. It now shows `$(error) Smithy LS`, with the reason in its tooltip [#342](https://github.com/smithy-lang/smithy-vscode/pull/342)
- Fixed the version picker showing `Fetching available versions...` for 5 minutes when GitHub doesn't respond to the releases feed request. It now shows `Could not fetch Smithy Language Server versions from GitHub releases.` after 30 seconds, like the language server downloads. The Smithy output channel now also logs why the releases feed couldn't be fetched or parsed. When the feed lists no version 0.8.0 or later, the picker now shows `Found no Smithy Language Server version 0.8.0 or later in GitHub releases.` instead of the fetch error [#345](https://github.com/smithy-lang/smithy-vscode/pull/345), [#346](https://github.com/smithy-lang/smithy-vscode/pull/346)
- Fixed the language server failing to start on Windows when `smithy.server.executable` is the name of smithy-language-server's launch script in a quoted PATH entry, such as `"C:\Program Files\lsp"` [#348](https://github.com/smithy-lang/smithy-vscode/pull/348)

## 0.12.0 (2026-12-17)

- Raised the minimum `smithy.server.version` to 0.8.0. If it's set to a version from 0.4.0 to 0.7.0, the extension shows an error with a "Pick a version" button and doesn't start the language server until a supported version is picked [#289](https://github.com/smithy-lang/smithy-vscode/pull/289)
- Changed the extension to start smithy-language-server without the `0` port argument, which 0.7.0 and later don't need. `smithy.server.executable` must now run smithy-language-server 0.7.0 or later [#291](https://github.com/smithy-lang/smithy-vscode/pull/291)
- Changed `smithy.server.executable` to be machine-scoped, so it can only be set in user or remote settings. A value in workspace or folder settings is now ignored, and the extension uses the language server it downloads. To keep using a local build, move the setting to user settings [#297](https://github.com/smithy-lang/smithy-vscode/pull/297)
- Added support for Restricted Mode. In an untrusted workspace, `.smithy` files get syntax highlighting and snippets, and smithy-language-server starts once you trust the workspace, since it loads the project's dependencies. The selector and version commands and the version status bar item appear only in trusted workspaces [#298](https://github.com/smithy-lang/smithy-vscode/pull/298)
- Removed the `smithyLsp.*` settings, deprecated in 0.9.0. Use `smithy.trace.server` instead of `smithyLsp.trace.server`, `smithy.server.version` instead of `smithyLsp.version`, and `smithy.server.diagnostics.minimumSeverity` instead of `smithyLsp.diagnostics.minimumSeverity`. If you set only a `smithyLsp.*` setting, its `smithy.*` replacement or that setting's default now applies. For example, a version pinned only with `smithyLsp.version` changes to `latest.release`. `smithyLsp.onlyReloadOnSave` has no replacement [#290](https://github.com/smithy-lang/smithy-vscode/pull/290)
- Removed the `smithy.maxNumberOfProblems` and `smithyLsp.maxNumberOfProblems` settings, which had no effect [#290](https://github.com/smithy-lang/smithy-vscode/pull/290)
- Renamed the `Smithy:Selector:Run` and `Smithy:Selector:Clear` commands to `Smithy: Run Selector` and `Smithy: Clear Selector`, so typing "run selector" in the Command Palette finds them. The command IDs are unchanged [#296](https://github.com/smithy-lang/smithy-vscode/pull/296)
- Fixed `Smithy: Run Selector` and opening files from dependency JARs showing `Cannot read properties of undefined (reading 'sendRequest')` before the extension launches the language server, for example while the server downloads, or after setup fails because of an unsupported version or a failed download. They now show `Smithy Language Server isn't running.` [#300](https://github.com/smithy-lang/smithy-vscode/pull/300)
- Fixed `Smithy: Run Selector` and opening files from dependency JARs showing `Client is not running` after the language server fails to start. They now show `Smithy Language Server isn't running.` [#302](https://github.com/smithy-lang/smithy-vscode/pull/302)
- Fixed the extension restarting smithy-language-server up to 4 more times, with an error for each, when the server exits while starting, including while it restarts after a crash. A server that exits while starting is no longer restarted [#303](https://github.com/smithy-lang/smithy-vscode/pull/303)

## 0.11.3 (2026-12-11)

- Changed the extension to restart smithy-language-server when `smithy.server.javaHome` changes, instead of requiring a window reload. The server restarts with the version it's running, without checking for a newer release, and keeps running if the new path has no `bin/java` [#268](https://github.com/smithy-lang/smithy-vscode/pull/268), [#274](https://github.com/smithy-lang/smithy-vscode/pull/274)
- Changed the extension to restart smithy-language-server when `smithy.server.executable` changes, instead of requiring a window reload. The running server keeps running if the new executable doesn't exist or isn't executable [#275](https://github.com/smithy-lang/smithy-vscode/pull/275)
- Changed the extension to restart smithy-language-server when `smithy.server.diagnostics.minimumSeverity` changes, instead of requiring a window reload [#278](https://github.com/smithy-lang/smithy-vscode/pull/278)
- Changed `Smithy:Selector:Run` to show an error for an invalid selector expression, which smithy-language-server 0.11.0 and later report [#281](https://github.com/smithy-lang/smithy-vscode/pull/281)

## 0.11.2 (2026-12-04)

- Fixed the language server version picker listing versions from Maven Central that aren't on GitHub releases yet. It now lists the 10 most recently published GitHub releases [#231](https://github.com/smithy-lang/smithy-vscode/pull/231)
- Changed the extension to restart smithy-language-server when `smithy.server.version` changes, instead of asking you to reload the window. The running server keeps running while the new version downloads, and keeps running if the download fails or the version isn't supported [#233](https://github.com/smithy-lang/smithy-vscode/pull/233)
- Fixed `Smithy:Selector:Run` not highlighting matching shapes on Windows or when the file path contains a space [#244](https://github.com/smithy-lang/smithy-vscode/pull/244)
- Fixed the language server failing to start on Windows when `smithy.server.executable` is a `.bat` or `.cmd` file [#250](https://github.com/smithy-lang/smithy-vscode/pull/250)
- Fixed the language server failing to start on Windows when `smithy.server.executable` is the name of a `.bat` or `.cmd` file on PATH [#255](https://github.com/smithy-lang/smithy-vscode/pull/255)

## 0.11.1 (2026-11-24)

- Added the `smithy.server.javaHome` setting to run the downloaded smithy-language-server with your own Java installation [#212](https://github.com/smithy-lang/smithy-vscode/pull/212)

## 0.11.0 (2026-11-17)

- Replaced Coursier with smithy-language-server's self-contained release zips, which include a Java runtime and run natively on Apple Silicon. The language server is now downloaded only from GitHub releases, and the first start downloads about 30 MB instead of about 270 MB. `smithy.server.version` accepts `latest.release` or an exact version from 0.4.0 onward. To run a local build, use `smithy.server.executable` [#198](https://github.com/smithy-lang/smithy-vscode/pull/198)
- Fixed smithy-language-server 0.4.0 to 0.7.0 failing to start with Smithy 1.74.0 and later [#198](https://github.com/smithy-lang/smithy-vscode/pull/198)

## 0.10.2 (2026-11-09)

- Moved extension and language server logs to the "Smithy" output channel (previously "Smithy Language Server") [#181](https://github.com/smithy-lang/smithy-vscode/pull/181)

## 0.10.1 (2026-10-20)

- Switched the extension bundler from webpack to rolldown [#160](https://github.com/smithy-lang/smithy-vscode/pull/160)
- Fixed the Coursier download hanging on network errors, and deleting an existing Coursier download when another window tried to download it [#156](https://github.com/smithy-lang/smithy-vscode/pull/156)
- Fixed the language server failing to start when `smithy.server.version` is set to `null`, and added a clear error when Coursier can't be downloaded for the current platform [#169](https://github.com/smithy-lang/smithy-vscode/pull/169)
- Updated vscode-languageclient from 8.1 to 10.1. LSP message traces are no longer shown by default; set the output channel's log level to Trace to enable them, with `smithy.trace.server` controlling their verbosity [#170](https://github.com/smithy-lang/smithy-vscode/pull/170)
- Changed extension activation to complete once the language server has started, so a server that fails to start is reported as an activation failure [#176](https://github.com/smithy-lang/smithy-vscode/pull/176)

## 0.10.0 (2026-10-05)

- Raised the minimum supported VS Code version from 1.84.1 to 1.114.0 [#155](https://github.com/smithy-lang/smithy-vscode/pull/155)
- Added syntax highlighting support for Smithy IDL 2.1, and fixed several grammar bugs [#154](https://github.com/smithy-lang/smithy-vscode/pull/154)
- Fixed a number of syntax highlighting bugs, and added support for apply blocks [#137](https://github.com/smithy-lang/smithy-vscode/pull/137)
- Updated Coursier to v2.0.10, and added support for ARM64 Linux when downloading Coursier [#139](https://github.com/smithy-lang/smithy-vscode/pull/139)

## 0.9.2 (2026-06-08)

- Added a prompt to change the language server version when a project-specific version is detected [#129](https://github.com/smithy-lang/smithy-vscode/pull/129)
- Changed the default smithy-language-server version to resolve to the latest released version [#127](https://github.com/smithy-lang/smithy-vscode/pull/127)

## 0.9.1 (2025-10-13)

- Fixed bug where language server could not load [#115](https://github.com/smithy-lang/smithy-vscode/pull/114)

## 0.9.0 (2025-04-16)

- Added setting to run the smithy-language-server using a specific executable [#106](https://github.com/smithy-lang/smithy-vscode/pull/106)
- Changed name of settings to `smithy.*` and deprecated old settings [#106](https://github.com/smithy-lang/smithy-vscode/pull/106)
- Added syntax highlighting for hovering on members [#107](https://github.com/smithy-lang/smithy-vscode/pull/107)
- Updated smithy-language-server version to 0.7.0 [#108](https://github.com/smithy-lang/smithy-vscode/pull/108)

## 0.8.0 (2025-03-10)

- Updated smithy-language-server version to 0.6.0 [#103](https://github.com/smithy-lang/smithy-vscode/pull/103)
- Use language server for smithy-build.json support [#102](https://github.com/smithy-lang/smithy-vscode/pull/102)

## 0.7.0 (2024-11-26)

- Updated smithy-language-server version to 0.5.0 [#97](https://github.com/smithy-lang/smithy-vscode/pull/97)
- Extension now starts when any Smithy files are found in the workspace [#96](https://github.com/smithy-lang/smithy-vscode/pull/96)

## 0.6.1 (2024-09-09)

- Updated smithy-language-server version to 0.4.1 [#94](https://github.com/smithy-lang/smithy-vscode/pull/94)

## 0.6.0 (2024-08-02)

- Updated smithy-language-server version to 0.4.0 [#89](https://github.com/smithy-lang/smithy-vscode/pull/89)
- Removed configuration for .smithy.lsp.log file [#89](https://github.com/smithy-lang/smithy-vscode/pull/89)
- Added configuration option for model validation minimum severity [#89](https://github.com/smithy-lang/smithy-vscode/pull/89)
- Added configuration option for only reloading the model on save [#89](https://github.com/smithy-lang/smithy-vscode/pull/89)

## 0.5.4 (2023-11-09)

- Added configuration for LspLog file. [#82](https://github.com/smithy-lang/smithy-vscode/pull/82)
- Added `smithy-build.json` JSON Schema. [#76](https://github.com/smithy-lang/smithy-vscode/pull/76)
- Fixed grammar for `apply` statement. [#76](https://github.com/smithy-lang/smithy-vscode/pull/75)

## 0.5.3 (2023-03-17)

- Added model formatting via Smithy Language Server 0.2.3. [#67](https://github.com/awslabs/smithy-vscode/pull/67)

## 0.5.2 (2022-12-27)

- Updated to use [Smithy Language Server 0.2.2](https://github.com/awslabs/smithy-language-server/).

## 0.5.1 (2022-09-29)

- Updated to use [Smithy Language Server 0.2.1](https://github.com/awslabs/smithy-language-server/).
- Stopped switching focus to VSCode's output window when the extension receives a message. [#55](https://github.com/awslabs/smithy-vscode/pull/55)
- Allowed setting the root path to be used by the extension. [#54](https://github.com/awslabs/smithy-vscode/pull/54)
- Updated tests to use version 1.25.0 for Smithy packages. [#56](https://github.com/awslabs/smithy-vscode/pull/56)

## 0.5.0 (2022-08-29)

- Updated to use [Smithy Language Server 0.2.0](https://github.com/awslabs/smithy-language-server/) which adds support for
hover action and Smithy IDL 2 syntax. [#52](https://github.com/awslabs/smithy-vscode/pull/52)
- Added a new file icon for `*.smithy` files. [#51](https://github.com/awslabs/smithy-vscode/pull/51)

## 0.4.0 (2022-06-13)

- Updated to work with Smithy 2.0 syntax.
- Used [Smithy Language Server](https://github.com/awslabs/smithy-language-server/) for language features including:
auto-completion, jump to definition, model validations as diagnostics. [#32](https://github.com/awslabs/smithy-vscode/pull/32)
- Added `Smithy:Selector:Run` and `Smithy:Selector:Clear` commands for highlighting the results of running an
expression on the model in a workspace. [#33](https://github.com/awslabs/smithy-vscode/pull/33)

## 0.3.0 (2020-09-19)

- Updated to work with Smithy 1.0 syntax.

## 0.2.0 (2019-06-26)

- Add support for use statements.
- Add support for documentation comments.

## 0.1.0 (2019-05-06)

Initial release for Smithy IDL syntax highlighting.
