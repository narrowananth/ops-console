// Renders the AUR package ops-console-bin for one release:
//   node scripts/aur/render.mjs <version> <checksums.txt> <out-dir>
// writes <out-dir>/PKGBUILD and <out-dir>/.SRCINFO. The package keeps the release tarball as Homebrew's formula does,
// and its ops-console command (scripts/homebrew/entry.sh) installs that version into ~/.ops-console on first run.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checksumOf } from '../homebrew/render.mjs';

const here = import.meta.dirname;
const REPO_URL = 'https://github.com/narrowananth/ops-console';
export const PACKAGE = 'ops-console-bin';
const TARBALL = { x86_64: 'ops-console-linux-x64.tar.gz', aarch64: 'ops-console-linux-arm64.tar.gz' };

function check({ version, sha256X64, sha256Arm64 }) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`version "${version}" is not a plain release version`);
  for (const sum of [sha256X64, sha256Arm64]) {
    if (!/^[0-9a-f]{64}$/.test(sum)) throw new Error(`sha256 "${sum}" is not 64 hex digits`);
  }
}

const source = (version, arch) => `${TARBALL[arch]}::${REPO_URL}/releases/download/v${version}/${TARBALL[arch]}`;

/** The PKGBUILD: no extraction by makepkg, one tarball per architecture, the shared entry script as the command. */
export function renderPkgbuild({ version, sha256X64, sha256Arm64, entrySha256 }) {
  check({ version, sha256X64, sha256Arm64 });
  return `# Maintainer: Ops Console <https://opsconsole.org>
# Rendered by scripts/aur/render.mjs on each stable release; edit that script, not this file.
pkgname=${PACKAGE}
pkgver=${version}
pkgrel=1
pkgdesc='Local web console for production ops on top of Claude Code'
arch=('x86_64' 'aarch64')
url='https://opsconsole.org'
license=('MIT')
depends=('glibc' 'tar' 'gzip')
provides=('ops-console')
conflicts=('ops-console')
options=('!strip' '!debug')
noextract=('${TARBALL.x86_64}' '${TARBALL.aarch64}')
source=('ops-console-entry.sh::${REPO_URL}/raw/v${version}/scripts/homebrew/entry.sh')
sha256sums=('${entrySha256}')
source_x86_64=('${source(version, 'x86_64')}')
sha256sums_x86_64=('${sha256X64}')
source_aarch64=('${source(version, 'aarch64')}')
sha256sums_aarch64=('${sha256Arm64}')

package() {
  local tarball
  case "$CARCH" in
    x86_64) tarball=${TARBALL.x86_64} ;;
    aarch64) tarball=${TARBALL.aarch64} ;;
  esac
  local root="$pkgdir/usr/lib/ops-console"
  install -Dm644 "$srcdir/$tarball" "$root/libexec/release/$tarball"
  # install.sh reads the release folder: the tarball, its checksum line and the script itself.
  tar -xzf "$srcdir/$tarball" -C "$root/libexec/release" ./install.sh
  printf '%s  %s\\n' "$(sha256sum "$srcdir/$tarball" | cut -d' ' -f1)" "$tarball" > "$root/libexec/release/checksums.txt"
  printf '%s\\n' "$pkgver" > "$root/libexec/VERSION"
  install -Dm755 "$srcdir/ops-console-entry.sh" "$root/bin/ops-console"
  install -dm755 "$pkgdir/usr/bin"
  ln -s /usr/lib/ops-console/bin/ops-console "$pkgdir/usr/bin/ops-console"
}
`;
}

/** \`.SRCINFO\`, which the AUR reads instead of running the PKGBUILD. */
export function renderSrcinfo({ version, sha256X64, sha256Arm64, entrySha256 }) {
  check({ version, sha256X64, sha256Arm64 });
  return `pkgbase = ${PACKAGE}
\tpkgdesc = Local web console for production ops on top of Claude Code
\tpkgver = ${version}
\tpkgrel = 1
\turl = https://opsconsole.org
\tarch = x86_64
\tarch = aarch64
\tlicense = MIT
\tdepends = glibc
\tdepends = tar
\tdepends = gzip
\tprovides = ops-console
\tconflicts = ops-console
\tnoextract = ${TARBALL.x86_64}
\tnoextract = ${TARBALL.aarch64}
\toptions = !strip
\toptions = !debug
\tsource = ops-console-entry.sh::${REPO_URL}/raw/v${version}/scripts/homebrew/entry.sh
\tsha256sums = ${entrySha256}
\tsource_x86_64 = ${source(version, 'x86_64')}
\tsha256sums_x86_64 = ${sha256X64}
\tsource_aarch64 = ${source(version, 'aarch64')}
\tsha256sums_aarch64 = ${sha256Arm64}

pkgname = ${PACKAGE}
`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [version, checksumsFile, out] = process.argv.slice(2);
  const checksums = await readFile(checksumsFile, 'utf8');
  const { createHash } = await import('node:crypto');
  const entry = await readFile(path.join(here, '..', 'homebrew', 'entry.sh'));
  const input = {
    version,
    sha256X64: checksumOf(checksums, TARBALL.x86_64),
    sha256Arm64: checksumOf(checksums, TARBALL.aarch64),
    entrySha256: createHash('sha256').update(entry).digest('hex'),
  };
  await mkdir(out, { recursive: true });
  await writeFile(path.join(out, 'PKGBUILD'), renderPkgbuild(input));
  await writeFile(path.join(out, '.SRCINFO'), renderSrcinfo(input));
}
