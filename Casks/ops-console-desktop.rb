cask "ops-console-desktop" do
  arch arm: "arm64", intel: "x64"

  version "3.0.3"
  sha256 arm:   "5938c1db2193ab8ea3fc90221126fff88dbc2fa06b765ff5d6b95779e5223092",
         intel: "63b06d85ea711330a086352b404e4c020a8e7fa10e0aae8d990f15d047256190"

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
