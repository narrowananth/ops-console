# Update and uninstall

Update Ops Console to a new release, run it on another port, or remove it. An update keeps your data, sign-ins and settings.

## Update

<div class="os-tabs">
<div data-os="From the console">

1. Click the version at the foot of the sidebar.
2. Press Check now, then Update to the new version.
3. The console restarts and the page reconnects.

While agent runs are going, the button waits for them; Update now installs at once and stops them. Update automatically, on at first, installs new versions when no agent runs.

</div>
<div data-os="From a terminal">

```
ops-console update
```

It installs the latest release, then restarts a running console at once, stopping any agent runs.

</div>
<div data-os="Homebrew or Scoop">

```
brew upgrade ops-console
```

or `scoop update ops-console`. The next `ops-console` command installs the new version and restarts a running console.

</div>
</div>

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
