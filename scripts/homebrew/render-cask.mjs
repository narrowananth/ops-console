// Renders the Homebrew cask for one release's Desktop app:
//   node scripts/homebrew/render-cask.mjs <version> <checksums.txt> > Casks/ops-console-desktop.rb
// checksums.txt is the release's, with a line for each macOS dmg. The cask needs the ops-console formula: the Desktop
// app opens the console that command installs.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { checksumOf } from './render.mjs';

export const DMG = { arm64: 'ops-console-desktop-mac-arm64.dmg', x64: 'ops-console-desktop-mac-x64.dmg' };

export function renderCask({ version, sha256Arm64, sha256X64 }) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`version "${version}" is not a plain release version`);
  for (const sum of [sha256Arm64, sha256X64]) {
    if (!/^[0-9a-f]{64}$/.test(sum)) throw new Error(`sha256 "${sum}" is not 64 hex digits`);
  }
  return `cask "ops-console-desktop" do
  arch arm: "arm64", intel: "x64"

  version "${version}"
  sha256 arm:   "${sha256Arm64}",
         intel: "${sha256X64}"

  url "https://github.com/narrowananth/ops-console/releases/download/v#{version}/ops-console-desktop-mac-#{arch}.dmg"
  name "Ops Console"
  desc "Desktop app for the Ops Console daemon"
  homepage "https://opsconsole.org/"

  auto_updates true
  depends_on formula: "narrowananth/ops-console/ops-console"
  depends_on :macos

  app "Ops Console.app"

  zap trash: "~/Library/Application Support/ops-console-desktop"

  caveats <<~EOS
    The desktop app opens the console the ops-console command runs. Start it once with:
      ops-console start
  EOS
end
`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [version, checksumsFile] = process.argv.slice(2);
  const checksums = await readFile(checksumsFile, 'utf8');
  process.stdout.write(
    renderCask({ version, sha256Arm64: checksumOf(checksums, DMG.arm64), sha256X64: checksumOf(checksums, DMG.x64) }),
  );
}
