cask "ops-console-desktop" do
  arch arm: "arm64", intel: "x64"

  version "3.2.5"
  sha256 arm:   "78d04f25dfd6eb049399f7235cc9816708e25050f704fc08c07c1da50370b39c",
         intel: "c28e2e59febe6bb3c0191adde029f8978d2170a42caea7baff891b434748b90b"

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
