import type { Configuration } from 'electron-builder';

type Env = Record<string, string | undefined>;

const set = (value: string | undefined) => (value?.trim() ?? '') !== '';

/**
 * How the release signs the desktop app on `platform`, from the environment alone. macOS signs with a Developer ID from
 * CSC_LINK (or CSC_NAME, a keychain identity) and notarizes when Apple's credentials are there too; Windows signs with
 * WIN_CSC_LINK or CSC_LINK. With none set, the build is unsigned: ad hoc on macOS, which Apple silicon needs to run it.
 */
export function signing(env: Env, platform: NodeJS.Platform): { signed: boolean; notarize: boolean } {
  if (platform === 'darwin') {
    const signed = set(env.CSC_LINK) || set(env.CSC_NAME);
    const appleId = set(env.APPLE_ID) && set(env.APPLE_APP_SPECIFIC_PASSWORD) && set(env.APPLE_TEAM_ID);
    const apiKey = set(env.APPLE_API_KEY) && set(env.APPLE_API_KEY_ID) && set(env.APPLE_API_ISSUER);
    return { signed, notarize: signed && (appleId || apiKey) };
  }
  if (platform === 'win32') return { signed: set(env.WIN_CSC_LINK) || set(env.CSC_LINK), notarize: false };
  return { signed: false, notarize: false };
}

const SIGNING_VARS = [
  'CSC_LINK',
  'CSC_KEY_PASSWORD',
  'CSC_NAME',
  'WIN_CSC_LINK',
  'WIN_CSC_KEY_PASSWORD',
  'APPLE_ID',
  'APPLE_APP_SPECIFIC_PASSWORD',
  'APPLE_TEAM_ID',
  'APPLE_API_KEY',
  'APPLE_API_KEY_ID',
  'APPLE_API_ISSUER',
];

/**
 * The environment without signing variables that are blank. A secret the repository does not hold reaches a release job
 * as an empty string, and electron-builder, which reads these itself, takes an empty CSC_LINK as a certificate path.
 */
export function withoutBlankSigning(env: Env): Env {
  return Object.fromEntries(Object.entries(env).filter(([name, value]) => !SIGNING_VARS.includes(name) || set(value)));
}

// electron-builder's own macros, filled per installer. No version in the name: `releases/latest/download/<name>` then
// always finds the newest, which install.sh and install.ps1 read, and an AppImage is replaced in place.
// biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder expands these, not JavaScript
const artifact = 'ops-console-desktop-${os}-${arch}.${ext}';

/** electron-builder's configuration for this OS's installers: a dmg and zip on macOS, NSIS for x64 and arm64 on
 * Windows, a deb and an AppImage on Linux. */
export function builderConfig(env: Env, platform: NodeJS.Platform, version: string): Configuration {
  const { signed, notarize } = signing(env, platform);
  return {
    appId: 'dev.ops-console.desktop',
    // The app's name on macOS and Windows: its bundle, its program and the dmg's window. An `executableName` here would
    // replace it in all three.
    productName: 'Ops Console',
    copyright: 'Copyright © Ops Console contributors',
    directories: { output: 'out', buildResources: 'resources' },
    files: ['dist/**', 'package.json'],
    asar: true,
    // The app updates only when macOS can check its signature; it reads this to say so instead of failing.
    extraMetadata: {
      version,
      main: 'dist/main.cjs',
      opsConsoleSigned: signed,
      // The one-click Windows installer names its folder under LOCALAPPDATA\Programs after this.
      name: 'Ops Console',
      // Linux matches a window to the `.desktop` entry install.sh writes by this, and takes the app's name from it.
      desktopName: 'ops-console-desktop.desktop',
      // A deb names its project's page.
      homepage: 'https://opsconsole.org',
    },
    // http and https make the app a browser macOS can set as the default one; with the HTML document type below.
    protocols: [
      { name: 'Ops Console', schemes: ['ops-console'] },
      { name: 'Web site URL', schemes: ['http', 'https'], role: 'Viewer' },
    ],
    // electron-updater reads its feed from here: the latest release of this repository.
    publish: [{ provider: 'github', owner: 'narrowananth', repo: 'ops-console', releaseType: 'release' }],
    mac: {
      category: 'public.app-category.developer-tools',
      extendInfo: {
        NSAppleEventsUsageDescription: 'Ops Console asks which window is in front when you attach a window snapshot.',
        CFBundleDocumentTypes: [
          {
            CFBundleTypeName: 'Web page',
            CFBundleTypeRole: 'Viewer',
            LSHandlerRank: 'Alternate',
            LSItemContentTypes: ['public.html', 'public.xhtml'],
          },
        ],
      },
      icon: 'resources/icon.icns',
      target: [
        { target: 'dmg', arch: ['arm64', 'x64'] },
        // Squirrel.Mac updates from the zip.
        { target: 'zip', arch: ['arm64', 'x64'] },
      ],
      artifactName: artifact,
      // `-` signs ad hoc: no Developer ID, but Apple silicon runs it.
      identity: signed ? undefined : '-',
      hardenedRuntime: signed,
      entitlements: 'resources/entitlements.mac.plist',
      entitlementsInherit: 'resources/entitlements.mac.plist',
      notarize,
    },
    win: {
      icon: 'resources/icon.png',
      target: [{ target: 'nsis', arch: ['x64', 'arm64'] }],
      artifactName: artifact,
    },
    // One installer per architecture, each named after it, so electron-updater picks the one matching the machine.
    nsis: { oneClick: true, perMachine: false, artifactName: artifact, buildUniversalInstaller: false },
    linux: {
      icon: 'resources/icon.png',
      category: 'Development',
      executableName: 'ops-console-desktop',
      // Only the Desktop link scheme: Linux picks its default browser elsewhere.
      protocols: [{ name: 'Ops Console', schemes: ['ops-console'] }],
      target: [
        { target: 'deb', arch: ['x64', 'arm64'] },
        { target: 'AppImage', arch: ['x64', 'arm64'] },
      ],
      artifactName: artifact,
      maintainer: 'Ops Console contributors',
    },
    // A double-click installs it on Debian and Ubuntu, and its AppArmor profile lets Chromium's sandbox start there.
    // electron-builder's own list leaves out the sound and graphics buffer libraries Electron 45 links to.
    deb: {
      packageName: 'ops-console-desktop',
      depends: [
        'libasound2t64 | libasound2',
        'libatspi2.0-0',
        'libgbm1',
        'libgtk-3-0',
        'libnotify4',
        'libnss3',
        'libsecret-1-0',
        'libuuid1',
        'libxss1',
        'libxtst6',
        'xdg-utils',
      ],
    },
    // This runtime carries its own FUSE: the default one needs libfuse2, which Ubuntu no longer comes with.
    toolsets: { appimage: '1.0.3' },
  };
}
