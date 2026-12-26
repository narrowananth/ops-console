cask "ops-console-desktop" do
  arch arm: "arm64", intel: "x64"

  version "3.1.3"
  sha256 arm:   "3494398a645d15e51a94ad5d74c1e9d8e908a49e5f334af457119339549e0de5",
         intel: "cec869ed948abe8e9b71502965a4e43eb08d468dc2f127af61ca9d3a678c82d0"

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
