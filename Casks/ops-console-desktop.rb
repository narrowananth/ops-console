cask "ops-console-desktop" do
  arch arm: "arm64", intel: "x64"

  version "3.1.4"
  sha256 arm:   "d1a2c0958ea5640495013ab88e622a6f6031e28f89595ef65ff23a46b08db55e",
         intel: "9cae374b21713b45a898f9fbb4c506247a71bde02728de0102290f5a6d49845f"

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
