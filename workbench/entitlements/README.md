# macOS signing roles

Code - OSS plugin/extension helpers need **allow-jit**, unsigned executable memory and disabled library validation for user-installed native extensions. Keep these exceptions scoped to the plugin helper; the main editor and normal helpers retain their separate profiles. The generic Electron 1.3.3 plugin default lacked allow-jit and caused the Developer ID signed extension host to exit with code 5, despite passing notarization. An ad-hoc build did not expose that failure.

Profiles follow the maintained upstream roles: [app](https://github.com/microsoft/vscode/blob/main/build/azure-pipelines/darwin/app-entitlements.plist), [helper](https://github.com/microsoft/vscode/blob/main/build/azure-pipelines/darwin/helper-entitlements.plist), [plugin](https://github.com/microsoft/vscode/blob/main/build/azure-pipelines/darwin/helper-plugin-entitlements.plist). Reviewed November 27, 2026. The signing script uses the local tracked files, not a moving remote download.

A native empty-profile startup check must load the actual agent backend before notarization submission. That startup check does not replace cold model/runtime installation and inference qualification.
