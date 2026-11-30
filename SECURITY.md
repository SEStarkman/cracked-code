# Security

## Reporting a vulnerability

Use [GitHub’s private vulnerability reporting](https://github.com/SEStarkman/cracked-code/security/advisories/new). If private reporting is unavailable, contact the maintainer through the [GitHub profile](https://github.com/SEStarkman) to arrange a private channel. Do not put secrets or exploit details in a public issue.

Include the affected version, platform/model format, minimal reproduction and the boundary involved. Redact access tokens, local paths, chats, photos and project credentials. Only the latest preview is actively maintained; there is no promised response-time SLA.

## Boundaries

- Coding models run locally. Reviewed file changes and approved commands are mediated by the app.
- The native terminal runs with your account’s normal permissions. Workspace Trust and reviewing commands remain important.
- External pages and model metadata are untrusted data. Discovery never installs arbitrary code from a model repository.
- Runtimes and supported model packs use pinned checksums. Supported setup repairs only the app-managed environment.
- Agent browsing uses an isolated profile. Online searches, page reads and downloads contact external services; offline mode blocks those external operations.
- In Private mode, agent web tools connect only through the bundled, checksum-pinned Tor client with remote DNS, and fail closed when it is not connected. Tor hides the IP address, not the content of a query or URL. Model downloads and update checks stay direct.
- Chats, reference photos, learned character data and generated outputs are local user data and must never be committed or included in releases.

A clean secret scan is not a guarantee that software has no vulnerabilities. Report suspected leaks privately. Rotate an exposed credential before attempting Git-history cleanup; deleting a file in a later commit does not remove its earlier versions.
