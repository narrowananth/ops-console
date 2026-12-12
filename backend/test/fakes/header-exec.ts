import { argvKey, runMcpExec } from '../../src/mcp/launcher';
import { NpmPackages } from '../../src/mcp/npm-packages';
import { FakeKeychain } from './keychain';

/**
 * `ops-console mcp-exec <name> -- <command> <args>` with the Keychain item a key-holding Connector writes, `<NAME>_AUTH`
 * set to the header value, for a test that drives the server over this process's stdio. `argv`: the packages folder,
 * the server's name, the header value, then the server's command and arguments as the launcher is given them.
 */
const [packages, name, header, ...command] = process.argv.slice(2);
if (!packages || !name || !header || command.length === 0) process.exit(2);
const keychain = new FakeKeychain();
await keychain.set(`mcp:${name}`, JSON.stringify({ [`${name.toUpperCase()}_AUTH`]: header }));
await keychain.set(argvKey(name), JSON.stringify(command));
process.exit(await runMcpExec([name, '--', ...command], keychain, undefined, undefined, new NpmPackages(packages)));
