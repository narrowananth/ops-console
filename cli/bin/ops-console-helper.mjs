// Runs app/<helper>.js as Node would run it, with the arguments after the helper's name. Windows' ops-console.cmd
// starts this with every argument as typed, since a batch file cannot drop its first one without parsing the rest.
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [node, self, name, ...rest] = process.argv;
const script = path.join(path.dirname(self), '..', 'app', `${name}.js`);
process.argv = [node, script, ...rest];
await import(pathToFileURL(script).href);
