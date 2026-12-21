import { describe, expect, it } from 'vitest';
import { builderConfig } from '../src/builder-config';

describe('the installers', () => {
  it('are unsigned when the environment holds no signing identity: ad hoc on macOS, so Apple silicon runs them', () => {
    const mac = builderConfig({ CSC_LINK: '  ' }, 'darwin', '2.3.0');
    expect(mac.mac).toMatchObject({ identity: '-', notarize: false, hardenedRuntime: false });
    expect(mac.extraMetadata).toMatchObject({ version: '2.3.0', opsConsoleSigned: false });
    expect(builderConfig({}, 'win32', '2.3.0').extraMetadata).toMatchObject({ opsConsoleSigned: false });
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
