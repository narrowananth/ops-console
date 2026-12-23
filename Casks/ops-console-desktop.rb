cask "ops-console-desktop" do
  arch arm: "arm64", intel: "x64"

  version "3.0.0"
  sha256 arm:   "5769ff1c7a5adfa0084bb6f101e2c2ec47cfb55ec07978a39deb5f5fdc6d49df",
         intel: "565ee6b018986b7894bd10398121f2c5b01eb20b0fb13a38cb0571cb00261d09"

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
