import { describe, expect, it } from 'vitest';
import { builderConfig, withoutBlankSigning } from '../src/builder-config';

describe('the installers', () => {
  it('are unsigned when the environment holds no signing identity: ad hoc on macOS, so Apple silicon runs them', () => {
    const mac = builderConfig({ CSC_LINK: '  ' }, 'darwin', '2.3.0');
    expect(mac.mac).toMatchObject({ identity: '-', notarize: false, hardenedRuntime: false });
    expect(mac.extraMetadata).toMatchObject({ version: '2.3.0', opsConsoleSigned: false });
    expect(builderConfig({}, 'win32', '2.3.0').extraMetadata).toMatchObject({ opsConsoleSigned: false });
  });

  it('drop blank signing variables, which electron-builder reads itself as a certificate path', () => {
    // A secret the repository does not hold reaches the job as an empty string.
    const env = { CSC_LINK: '', CSC_KEY_PASSWORD: ' ', WIN_CSC_LINK: 'cert.pfx', APPLE_ID: '', PATH: '/usr/bin' };
    expect(withoutBlankSigning(env)).toEqual({ WIN_CSC_LINK: 'cert.pfx', PATH: '/usr/bin' });
  });

  it('sign with the identity the environment names, and notarize on macOS only with Apple credentials too', () => {
    const signedOnly = builderConfig({ CSC_LINK: 'cert.p12' }, 'darwin', '2.3.0');
    expect(signedOnly.mac).toMatchObject({ identity: undefined, notarize: false, hardenedRuntime: true });
    const notarized = builderConfig(
      { CSC_LINK: 'cert.p12', APPLE_ID: 'a@example.com', APPLE_APP_SPECIFIC_PASSWORD: 'p', APPLE_TEAM_ID: 'T' },
      'darwin',
      '2.3.0',
    );
    expect(notarized.mac).toMatchObject({ notarize: true });
    expect(notarized.extraMetadata).toMatchObject({ opsConsoleSigned: true });
    expect(builderConfig({ WIN_CSC_LINK: 'cert.pfx' }, 'win32', '2.3.0').extraMetadata).toMatchObject({
      opsConsoleSigned: true,
    });
  });
});

describe('what the installers register', () => {
  it('name each installer without its version, and on macOS register as a browser for web links and HTML files', () => {
    const mac = builderConfig({}, 'darwin', '2.3.0');
    // biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder's macros
    expect(mac.mac?.artifactName).toBe('ops-console-desktop-${os}-${arch}.${ext}');
    expect(mac.protocols).toEqual([
      { name: 'Ops Console', schemes: ['ops-console'] },
      { name: 'Web site URL', schemes: ['http', 'https'], role: 'Viewer' },
    ]);
    expect(mac.mac?.extendInfo).toMatchObject({
      CFBundleDocumentTypes: [expect.objectContaining({ LSItemContentTypes: ['public.html', 'public.xhtml'] })],
    });
    expect(builderConfig({}, 'linux', '2.3.0').linux?.protocols).toEqual([
      { name: 'Ops Console', schemes: ['ops-console'] },
    ]);
  });
});

describe('the Windows installers', () => {
  it('are one per architecture, x64 and arm64, so each machine downloads only its own', () => {
    const win = builderConfig({}, 'win32', '2.3.0');
    expect(win.win?.target).toEqual([{ target: 'nsis', arch: ['x64', 'arm64'] }]);
    expect(win.nsis).toMatchObject({ buildUniversalInstaller: false });
  });
});
