// The askpass helper of the console's `sudo` wrapper (Administrator access, Linux and macOS): `sudo -A` runs it and reads
// the password it prints. Its own entry, so a start loads the Keychain and nothing of the daemon.
import { LoginKeychain } from './keychain/keychain';
import { answerAskpass } from './machine/admin-key';
import { findOp } from './secrets/op-bin';
import { secretParts } from './secrets/secret-parts';

process.exitCode = await answerAskpass(
  secretParts(new LoginKeychain(process.env.OPS_CONSOLE_KEYCHAIN_SERVICE || undefined), async () =>
    findOp(process.env.PATH ?? ''),
  ).keychain,
  (text) => process.stdout.write(text),
);
