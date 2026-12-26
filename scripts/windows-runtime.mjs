// Puts Microsoft's C++ runtime beside the Windows binaries that need it. Windows does not come with it: on a machine
// where no other program installed it, the keychain module does not load and the daemon ends as it starts.
import { copyFile, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { peMachine } from './desktop/verify-windows.mjs';

const RUNTIME = /^(vcruntime|msvcp|concrt|vccorlib|vcomp)\d+.*\.dll$/i;

/** The DLLs a Windows binary names in its import table; none when it is no PE file. */
export function peImports(bytes) {
  if (!peMachine(bytes)) return [];
  const pe = bytes.readUInt32LE(0x3c);
  const optional = pe + 24;
  // The data directories follow the optional header's fixed part, which is longer in a 64-bit file.
  const directories = optional + (bytes.readUInt16LE(optional) === 0x20b ? 112 : 96);
  const firstSection = optional + bytes.readUInt16LE(pe + 20);
  const sections = Array.from({ length: bytes.readUInt16LE(pe + 6) }, (_, index) => {
    const at = firstSection + index * 40;
    return {
      address: bytes.readUInt32LE(at + 12),
      size: bytes.readUInt32LE(at + 16),
      raw: bytes.readUInt32LE(at + 20),
    };
  });
  const offset = (address) => {
    const section = sections.find((one) => address >= one.address && address < one.address + one.size);
    return section ? address - section.address + section.raw : null;
  };
  const names = [];
  const table = bytes.readUInt32LE(directories + 8);
  // One 20-byte entry for each DLL, its name's address at 12; an empty entry ends the table.
  for (let entry = table ? offset(table) : null; entry !== null; entry += 20) {
    const name = bytes.readUInt32LE(entry + 12);
    if (name === 0) break;
    const start = offset(name);
    if (start === null) break;
    names.push(bytes.toString('latin1', start, bytes.indexOf(0, start)));
  }
  return names;
}

/**
 * Copies each runtime DLL that a binary under `root` imports, and that is not beside it, from `system`, this machine's
 * System32. Beside the binary is where Windows looks first for what a native module needs. Gives the copies it made.
 */
export async function addWindowsRuntime(root, system) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const left = entries
    .filter((entry) => entry.isFile() && /\.(node|dll|exe)$/i.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));
  const added = [];
  for (let file = left.pop(); file; file = left.pop()) {
    const bytes = await readFile(file);
    const beside = new Set((await readdir(path.dirname(file))).map((name) => name.toLowerCase()));
    for (const name of peImports(bytes)) {
      if (!RUNTIME.test(name) || beside.has(name.toLowerCase())) continue;
      const source = path.join(system, name);
      const runtime = await readFile(source).catch(() => null);
      const [needs, is] = [peMachine(bytes), runtime && peMachine(runtime)];
      if (is !== needs) throw new Error(`${file} needs ${name} for ${needs}; ${source} is ${is ?? 'missing'}`);
      const copy = path.join(path.dirname(file), name);
      await copyFile(source, copy);
      added.push(copy);
      // One runtime DLL can need another.
      left.push(copy);
    }
  }
  return added;
}
