cask "ops-console-desktop" do
  arch arm: "arm64", intel: "x64"

  version "3.0.1"
  sha256 arm:   "d982412f2919cd54db9a976ccb50654aebbf827f04aee5d8d0142173e85399cf",
         intel: "73404c05c473b132fc2686b1743df394e108e1e0aa8bc8fac7a615742ddb8f58"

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
