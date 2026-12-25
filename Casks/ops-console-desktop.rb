cask "ops-console-desktop" do
  arch arm: "arm64", intel: "x64"

  version "3.0.2"
  sha256 arm:   "937f081ae7c2352977cc160194edbf71e9badc3de51f93ce45e3d2871a6d93c1",
         intel: "52435e89598320516cb29897e564802259eb24ac59725e4b1cdf596f85d21440"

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
