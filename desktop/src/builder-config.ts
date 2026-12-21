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

// electron-builder's own macros, filled per installer.
// biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder expands these, not JavaScript
const artifact = 'ops-console-desktop-${version}-${os}-${arch}.${ext}';

/** electron-builder's configuration for this OS's installers: a dmg and zip on macOS, NSIS on Windows, an AppImage on Linux. */
export function builderConfig(env: Env, platform: NodeJS.Platform, version: string): Configuration {
  const { signed, notarize } = signing(env, platform);
  return {
    appId: 'dev.ops-console.desktop',
    productName: 'Ops Console',
    executableName: 'ops-console-desktop',
    copyright: 'Copyright © Ops Console contributors',
    directories: { output: 'out', buildResources: 'resources' },
    files: ['dist/**', 'package.json'],
    asar: true,
    // The app updates only when macOS can check its signature; it reads this to say so instead of failing.
    extraMetadata: { version, main: 'dist/main.cjs', opsConsoleSigned: signed },
    protocols: [{ name: 'Ops Console', schemes: ['ops-console'] }],
    // electron-updater reads its feed from here: the latest release of this repository.
    publish: [{ provider: 'github', owner: 'narrowananth', repo: 'ops-console', releaseType: 'release' }],
    mac: {
      category: 'public.app-category.developer-tools',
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
      notarize,
    },
    win: {
      icon: 'resources/icon.png',
      target: [{ target: 'nsis', arch: ['x64'] }],
      artifactName: artifact,
    },
    nsis: { oneClick: true, perMachine: false, artifactName: artifact },
    linux: {
      icon: 'resources/icon.png',
      category: 'Development',
      target: [{ target: 'AppImage', arch: ['x64', 'arm64'] }],
      artifactName: artifact,
    },
  };
}
