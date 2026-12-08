# Roadmap

Where Ops Console goes from a macOS tool to one developers install anywhere. Items are ranked by adoption gained per unit of work, and each one that needs code becomes a spec (`/spec`).

Today the console runs on macOS 13.5 or later, on Apple silicon or Intel. `install.sh` rejects every other OS, and `release.yml` builds two darwin tarballs. Installing is `curl | sh` or Homebrew. Monitor reads five log sources: Datadog, OpenTelemetry logs, CloudWatch logs, Loki and New Relic.

## On hold

Owner decision. Each waits for the thing named, then moves back into the order below.

- Sign the binaries with an Apple Developer ID and notarize them, so Gatekeeper accepts a cask or browser download. Releases are ad hoc signed today. Spec: [sign-and-notarize-release](specs/sign-and-notarize-release.md). Waits for an Apple Developer Program membership.
- Finish Google OAuth verification for the Google Docs, Sheets and Drive Connectors. Until it passes, users see the unverified-app screen. `documents` and `spreadsheets` are sensitive scopes. `drive.readonly` is restricted and needs a paid third-party security assessment. No spec yet. Waits for the owner to restart it, and the current status in the Google Cloud console is not known.
- A sample repo with a failing route and mock Datadog alerts, so a new user can try the verify, review, fix and PR flow without production data. Spec: [sample-repo](specs/sample-repo.md). Low priority: it helps adoption and leaves the core flow as it is. Waits until onboarding outranks work on the core flow.
- Linux. It changes one decision: [ADR 0004](adr/0004-secrets-in-keychain.md) keeps secrets in the macOS Keychain, so Linux needs libsecret or an equivalent behind the same interface. Agent runs need no sandbox design, since they run as the operator on every system ([ADR 0006](adr/0006-agent-runs-are-not-sandboxed.md)). launchd is replaced by a systemd user service. ADR 0004 is rewritten in place with the macOS-only design moved to Considered Options, with approval first. After the port: `.deb`, AUR and npm/npx packages, in that order of effort. The draft pull request for it was closed on 30 November 2026; it can be reopened. Waits for the owner to restart it, and comes first once restarted. The platform-neutral fixes it needs (one way to open a URL, one data folder path, Chrome found by a list, path checks for any separator, Claude Code's sign-in read per system) ship before it, on macOS, with no visible change.
- Windows, after Linux, because the secret store needs a different design. First WSL2, which reuses the Linux build, then a native build: an `install.ps1` and zip, a Task Scheduler task at logon in place of launchd, Credential Manager for secrets, ConPTY terminals and PowerShell in place of `ps` and `lsof`. Winget follows. Waits for the owner to restart it, after Linux.
- A webhook receiver, so a monitoring tool can push an Alert to the console the moment it fires. A push needs a way in to a daemon that listens on 127.0.0.1 only, and every route in (a tunnel, a relay server, a listener off loopback) conflicts with [ADR 0003](adr/0003-local-only-server.md). Scans and the OpenTelemetry Log folder already cover detection. No spec yet. Waits until a source cannot be read by Scan or Log folder, and an ADR 0003 design is approved.

## Self-serve onboarding

A user in any timezone should get from install to a first verified alert without asking anyone. What remains:

- A short video walkthrough of the flow. It needs data safe to show on camera, so it waits for the sample repo.

## Connectors

Shipped: Figma, Notion, Shortcut, Render and Terraform, and the Local tools and programs on this Mac. Next is AWS reads,
then the mobile, operations and product services in the order set by the stack. Plan, official documentation and open checks:
[connectors-roadmap](connectors-roadmap.md).

## 1. Automation for Trigger skills

Each agent button runs one Trigger skill that carries its old Playbook's steps in one run
([trigger-skills-replace-playbooks](specs/trigger-skills-replace-playbooks.md)). The next phase automates around it:
tracking which step a run is on, skipping a step and retrying from one, without the token cost of one turn per step that
the Playbooks had. No spec yet.

## 2. Localization

Translate the docs site first, then the UI. Do the UI after the screens settle, so strings do not churn. Target languages: Simplified Chinese, Japanese, Spanish, German and Korean. Extracting UI strings into message files is a prerequisite and can land earlier on its own.

## Order

| Step | Work | Needs ADR change |
| --- | --- | --- |
| 1 | Automation for Trigger skills | No |
| 2 | Localization | No |

On hold, outside the order: Linux and Windows, signing and Google verification, the sample repo and the video that waits for it, and the webhook receiver.
