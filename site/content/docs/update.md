# Update and uninstall

Update Ops Console to a new release, run it on another port, or remove it. An update keeps your data, sign-ins and settings.

## Update

<div class="os-tabs">
<div data-os="From the console">

1. Click the version at the foot of the sidebar.
2. Press Check now, then Update to the new version.
3. The console restarts and the page reconnects.

While agent runs are going, the button waits for them; Update now installs at once, and the runs it stops carry on after the restart. Update automatically, on at first, installs new versions when no agent runs.

Update in the sidebar, and in Settings › About, is Update everything: one press updates the agent CLIs that are behind, the console, and in the desktop app the app itself. Hover it to see what it would update. Its confirm lists each part, what it skips and why, and the runs a restart interrupts. While it works it shows each part's progress; the desktop app restarts last after a five-second countdown you can put off with Later. Retry runs only the parts that failed.

</div>
<div data-os="From a terminal">

```
ops-console update
```

It installs the newest release of your track, then asks before it restarts a running console; `--yes` restarts it without asking. Without a terminal or `--yes`, it installs and leaves the running console as it is.

</div>
<div data-os="Homebrew or Scoop">

```
brew upgrade ops-console
```

or `scoop update ops-console`. The next `ops-console` command installs the new version and restarts a running console.

</div>
</div>

## Tracks

Stable takes tagged releases. Nightly takes the builds a schedule publishes from main several times a day, named like `2.3.1-nightly.20261221.4`. A console follows the track of the version it runs.

- In the desktop app, Settings › About › Update track moves the app and the console together.
- In a terminal, `ops-console update --channel nightly` moves to Nightly. Back to Stable, an older version, needs `ops-console update --channel stable --allow-downgrade`.
- A move to an older version is refused while your database has changes that version does not know.

## When an update goes wrong

Before it installs, the console copies its database into `db-backup` in the data folder; with too little free disk for the copy it stops and says how much it needs. If the new version does not answer within 10 minutes, the console goes back to the version it left and puts the copy back, and Settings › About says so.

Runs an update stops carry on after the restart, unless you turned off Carry on runs after a restart in Settings › Storage & privacy › Maintenance. Runs waiting for your approval or answer do not.

## Agent CLIs

Settings › About lists Claude Code's `claude` and Cursor's `cursor-agent`: the version you have, the newest, and how each was installed. Update now runs the matching command, such as `brew upgrade`, `npm install -g`, or the CLI's own `claude update`. A CLI installed with mise, Nix, MacPorts, Chocolatey or WinGet shows the command to run yourself. Update refuses while a run of that agent is going.

Update agent CLIs automatically installs a newer CLI once it has been out a day and no agent is working, at most twice per version.

## Managed updates

An administrator can manage updates for everyone on a machine with a policy file (see [CLI and files](/docs/cli/#files-and-folders) for where it goes):

```json
{
  "schemaVersion": 1,
  "organization": "Example Corp",
  "limits": { "updates": { "mode": "auto", "feedUrl": "https://updates.example.com/ops-console/", "allowNightly": false } }
}
```

- `mode`: `auto`, or `off` when updates are handled outside the console; nothing then checks or installs.
- `feedUrl`: an HTTPS mirror in GitHub's release layout: `latest*.yml`, `nightly*.yml` and the desktop installers at its root, each release's archives and `checksums.txt` under `v<version>/`.
- `allowNightly: false` keeps every install on Stable.

A policy file that cannot be read turns updates off and says so.

## Use another port

The console listens on `127.0.0.1:4545`. To change it:

```
OPS_CONSOLE_PORT=4546 ops-console start
```

Set it on every `start` and `update`, or the console goes back to 4545.

## Uninstall

1. Disconnect your Connectors in Integrations, so each takes its access back at the service.
2. Run `ops-console uninstall`. It turns Administrator access off and removes the app and the command. Your data and logs stay.
3. If you used Homebrew or Scoop, then run `brew uninstall ops-console` or `scoop uninstall ops-console`.

To remove everything, also delete the data and log folders listed on [CLI and files](/docs/cli/#files-and-folders), and the items named `ops-console` in your OS secret store.
