cask "ops-console-desktop" do
  arch arm: "arm64", intel: "x64"

  version "3.2.4"
  sha256 arm:   "0a66d0ffc8f338873c853b5a9326595a687e872240742dc4af2558ece9517e57",
         intel: "c6d261307b303e4d241eba3d4267aaf548f4111be8292962fa1f5a3549bb19b0"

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
