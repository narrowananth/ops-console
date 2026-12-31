# Servers through the machine's own ssh

The console reaches a Server by running the `ssh` program already on this machine, one process a call, and reads what it
prints. Nothing is installed on the Server. Each Server has its own `ssh` config file in the data folder, which sets the
fingerprint check, the port, the user and the sign-in, then includes `~/.ssh/config`. A proxy command, a jump host, a
certificate or a hardware key that works in the operator's terminal therefore works here.

`ssh` checks the host key against the one the operator trusted and refuses any other. A password or a key's passphrase
reaches it through an askpass helper, which reads it from its environment, never from a command line. On macOS and Linux
one signed-in connection is kept for 60 seconds and shared by the calls to that Server.

Numbers come from a shell script sent on standard input. A database is reached with `ssh -W` behind a Server door
([ADR 0003](0003-local-only-server.md)).

## Consequences

The console learns why a call failed from the text `ssh` prints, and that text can change between OpenSSH versions. A
line it does not know shows as it is, and is not tried again.

A Server behind a sign-in that needs a browser, such as Cloudflare Access, works while that sign-in lasts and fails when it
runs out, since the proxy command cannot ask while no one is there.

The shared connection keeps the host key it was opened with, so a changed key is noticed when the next connection opens,
up to 60 seconds after the last call. Windows' `ssh` cannot share a connection, so each call there signs in again.

A machine without `ssh` cannot use Servers. macOS, Windows 10 and later and most Linux distributions ship it.

## Considered Options

- **An SSH library in the daemon** (`ssh2`): typed errors, one connection for everything and no process a call. It reads
  no `~/.ssh/config`, so proxies, jump hosts, certificates, hardware keys and agents would each be code of ours, and a
  machine that works in the terminal could fail in the console.
- **An agent program on the Server**: live metrics with no polling. It is one more thing to install, update and trust on
  every machine, for numbers one shell script reads.
- **`ssh-keyscan` for the fingerprint**: made for it, but it ignores `~/.ssh/config`, so it cannot see a machine behind a
  proxy.
- **`ssh -L` for databases**: `ssh` does the forwarding by itself. Its port has to be picked before `ssh` starts, so
  another program can take it in between, and a container that restarts with a new address needs a new tunnel.
- **Docker's own remote API**: typed answers for containers. It is a second way in with its own setup, and says nothing
  about the rest of the machine.
