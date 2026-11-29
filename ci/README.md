# Maintainer CI

Source development needs no GCP/Firebase account, deployment credential, private CI repository or `.env` file. GitHub pull requests run the normal source checks with read-only permissions. They never run privileged deployment jobs or receive release credentials.

## Concourse

Concourse coordinates website staging and qualified native-artifact publication. Maintainers install through the shared Concourse installer (public checkout needs no Git credential):

```sh
STARKLABS_CI_ROOT=/path/to/starklabs-ci bash ci/set-pipeline.sh --target YOUR_TARGET
```

The source pipeline prepares website assets, validates a selected native candidate, and keeps production promotion manual. Installing changed pipeline source is a separate maintainer operation. The deployed pipeline may differ until installation is explicitly performed.

The app’s public deployment names and URLs in `release-config.json` identify the official service; they are not credentials and do not authorize access. Forks must use their own deployment configuration. Public source checkout uses HTTPS. A private repository needs separately configured read-only Git access until it is made public.

Cloud publication uses the worker’s identity/ADC, not committed JSON keys. `GOOGLE_OAUTH_ACCESS_TOKEN` is an optional short-lived administrator staging override, never an application or contributor requirement. Do not print it, put it in command arguments or save it in Git. Shared worker credentials must not be exposed to untrusted pull requests.

## Infrastructure

Terraform templates use explicit project and CI service-account variables. Backend settings live in an ignored local file; see `terraform/backend.hcl.example`. Configure your own state bucket, project and principal before initializing. Never apply sample values to a real environment. State, saved plans, credentials and signing keys stay outside Git.

For an enabled update-service CI job, provision its ignored `terraform/updates/backend.hcl` and protected `TF_VAR_project_id` / `TF_VAR_ci_service_account` inputs. Missing configuration fails before deployment. These inputs are not required for source development or ordinary website builds.

The update-service foundation and deployment are optional and are not activated by cloning this repository. Building a new native release needs a configured macOS executor, signing/notary access, immutable artifact storage and real-model qualification. No particular hosted Apple build service is required.

## Publication contract

- Stage immutable, source-bound website/native objects before promotion.
- Only advance a channel after exact artifact and qualification checks pass.
- Use a saved source-bound infrastructure plan and generation-conditional release-catalog promotion; reject stale or backward updates.
- Keep the public archive, checksum and redacted provenance consistent.
- Verify the deployed site/download and the native upgrade path. A successful build is not a verified release.

See [release instructions](../docs/releases.md) for native gates and the current disabled updater state.
