import { describe, expect, it } from 'vitest';
import { deviceSignInPrompt, refusedSignIn, verifiedSignIn } from '../src/connectors/microsoft-365';

/** What `--login` printed in Softeria's 0.204.1: MSAL's device code message, then the result of `--verify-login`. */
const RECORDED =
  '\nTo sign in, use a web browser to open the page https://microsoft.com/devicelogin and enter the code FX7Q2M9KD to authenticate.\n\n' +
  '{"success":true,"message":"Login successful","userData":{"displayName":"Operator","userPrincipalName":"operator@example.com"}}\n';

describe("reading the code and the link from `--login`'s output", () => {
  it('finds both in MSAL message as the server prints it', () => {
    expect(deviceSignInPrompt(RECORDED)).toEqual({ code: 'FX7Q2M9KD', url: 'https://microsoft.com/devicelogin' });
  });

  it('finds them anywhere, in any order, around npm noise and with other link shapes', () => {
    for (const [output, code, url] of [
      [
        'npm warn exec The following package was not found and will be installed: @softeria/ms-365-mcp-server@0.204.1\nYour code: AB12CD34\nOpen https://login.microsoft.com/device to sign in.\n',
        'AB12CD34',
        'https://login.microsoft.com/device',
      ],
      [
        'Go to https://www.microsoft.com/link, then enter the code ZK4PQ7WE2.',
        'ZK4PQ7WE2',
        'https://www.microsoft.com/link',
      ],
      [
        'Sign in at https://microsoft.com/devicelogin?otc=1 (code: QW8ER5TY1)',
        'QW8ER5TY1',
        'https://microsoft.com/devicelogin?otc=1',
      ],
    ] as const) {
      expect(deviceSignInPrompt(output), output).toEqual({ code, url });
    }
  });

  it('shows a link with no code, and neither while the output names none yet', () => {
    expect(deviceSignInPrompt('To sign in, use a web browser to open the page https://microsoft.com/devicelogin and enter the')).toEqual({
      code: null,
      url: 'https://microsoft.com/devicelogin',
    });
    expect(deviceSignInPrompt('')).toEqual({ code: null, url: null });
    // A part of the message cut mid-way names nothing that is not there.
    expect(deviceSignInPrompt('\nTo sign in, use a web browser to open the page https://microsoft.com/devi')).toEqual({
      code: null,
      url: null,
    });
    // An address that is not Microsoft's sign-in page is not the link, and an npm word in capitals is not the code.
    expect(
      deviceSignInPrompt('npm WARN DEPRECATED https://github.com/softeria/ms-365-mcp-server UNSUPPORTED ENGINE'),
    ).toEqual({ code: null, url: null });
  });
});

describe("what `--verify-login` and a failed `--login` say", () => {
  it('reads the signed-in email, or why not, from the JSON line after any other output', () => {
    expect(verifiedSignIn(RECORDED)).toEqual({ signedIn: true, email: 'operator@example.com' });
    expect(verifiedSignIn('npm warn exec installing\n{"success":false,"message":"Login failed: No valid token found"}\n')).toEqual({
      signedIn: false,
      reason: 'Login failed: No valid token found',
    });
    expect(verifiedSignIn('{"success":true,"message":"Login successful","userData":{"displayName":"Operator"}}')).toEqual({
      signedIn: true,
      email: null,
    });
    expect(verifiedSignIn('nothing that parses')).toBeNull();
  });

  it("keeps Microsoft's reason, and tells an operator whose tenant refused consent what to do", () => {
    const consent =
      "npm warn exec The following package was not found and will be installed\nAADSTS65001: The user or administrator has not consented to use the application with ID '084a3e9f-a9f4-43f7-89f9-d229cf97853e' named 'ms-365-mcp-server'. Send an interactive authorization request for this user and resource. Trace ID: 1f0c Correlation ID: 9d2e Timestamp: 2026-12-12 10:00:00Z\n";
    expect(refusedSignIn(consent)).toBe(
      "Microsoft refused the sign-in: AADSTS65001: The user or administrator has not consented to use the application with ID '084a3e9f-a9f4-43f7-89f9-d229cf97853e' named 'ms-365-mcp-server'. Send an interactive authorization request for this user and resource. Your tenant's admin must grant consent to the app; Connect works once they have.",
    );
    expect(refusedSignIn('AADSTS90094: An administrator of Example has set a policy that requires admin approval.')).toContain(
      "Your tenant's admin must grant consent to the app",
    );
    expect(refusedSignIn('Error in device code flow: AADSTS70016: The device code expired.\n')).toBe(
      'Microsoft refused the sign-in: Error in device code flow: AADSTS70016: The device code expired.',
    );
    expect(refusedSignIn('')).toBe('Microsoft 365 sign-in did not finish');
    expect(refusedSignIn(`AADSTS50020: ${'x'.repeat(2000)}`).length).toBeLessThan(400);
  });
});
