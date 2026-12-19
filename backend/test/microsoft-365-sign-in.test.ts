import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SignInPrompt } from '../src/connectors/connector-tools';
import { deviceSignInPrompt, loginFailure, microsoftTokenEnv, verifiedSignIn } from '../src/connectors/microsoft-365';
import { FakeMicrosoft365 } from './fakes/microsoft-365';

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
    expect(
      deviceSignInPrompt(
        'To sign in, use a web browser to open the page https://microsoft.com/devicelogin and enter the',
      ),
    ).toEqual({
      code: null,
      url: 'https://microsoft.com/devicelogin',
    });
    expect(deviceSignInPrompt('')).toEqual({ code: null, url: null });
    // A code cut off mid-way is not read until a character after it shows it is whole.
    expect(deviceSignInPrompt('Your code: FX7Q2M')).toEqual({ code: null, url: null });
    expect(deviceSignInPrompt('Open https://login.microsoft.com/device then enter the code FX7Q2M9K')).toEqual({
      code: null,
      url: 'https://login.microsoft.com/device',
    });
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

describe('what `--verify-login` and a failed `--login` say', () => {
  it('reads the signed-in email, signed out, or a server that could not reach Graph or save the sign-in', () => {
    expect(verifiedSignIn(RECORDED)).toEqual({ signedIn: true, email: 'operator@example.com' });
    expect(
      verifiedSignIn('{"success":true,"message":"Login successful","userData":{"displayName":"Operator"}}'),
    ).toEqual({ signedIn: true, email: null });
    for (const message of [
      'Login failed: No valid token found',
      'Login failed: Silent token acquisition failed',
      'Login failed - no token received',
    ]) {
      expect(
        verifiedSignIn(`npm warn exec installing\n${JSON.stringify({ success: false, message })}\n`),
        message,
      ).toEqual({
        signedIn: false,
        down: false,
        reason: message,
      });
    }
    // Graph offline, throttled or failing, and a sign-in the server could not save, are not a sign-in to redo.
    for (const message of [
      'Login successful but Graph API access failed: 429',
      'Login successful but Graph API access failed: fetch failed',
      "Signed in as 'operator@example.com', but the refresh token was not written to the auth cache, so access would stop working when this access token expires.",
    ]) {
      expect(verifiedSignIn(JSON.stringify({ success: false, message })), message).toEqual({
        signedIn: false,
        down: true,
        reason: message,
      });
    }
    expect(verifiedSignIn('nothing that parses')).toBeNull();
  });

  it("keeps Microsoft's reason as a refusal, and tells an operator whose tenant refused consent what to do", () => {
    const consent =
      "npm warn exec The following package was not found and will be installed\nAADSTS65001: The user or administrator has not consented to use the application with ID '084a3e9f-a9f4-43f7-89f9-d229cf97853e' named 'ms-365-mcp-server'. Send an interactive authorization request for this user and resource. Trace ID: 1f0c Correlation ID: 9d2e Timestamp: 2026-12-12 10:00:00Z\n";
    expect(loginFailure('outlook', consent)).toEqual({
      down: false,
      detail:
        "Microsoft refused the sign-in: AADSTS65001: The user or administrator has not consented to use the application with ID '084a3e9f-a9f4-43f7-89f9-d229cf97853e' named 'ms-365-mcp-server'. Send an interactive authorization request for this user and resource. Your tenant's admin must grant consent to the app; Connect works once they have.",
    });
    expect(
      loginFailure('teams', 'AADSTS90094: An administrator of Example has set a policy that requires admin approval.')
        .detail,
    ).toContain("Your tenant's admin must grant consent to the app");
    expect(loginFailure('outlook', 'Error in device code flow: AADSTS70016: The device code expired.\n')).toEqual({
      down: false,
      detail: 'Microsoft refused the sign-in: Error in device code flow: AADSTS70016: The device code expired.',
    });
    expect(loginFailure('outlook', `AADSTS50020: ${'x'.repeat(2000)}`).detail.length).toBeLessThan(400);
  });

  it('reads an npx that could not start the server, or a sign-in the server could not save, as down, with no local path', () => {
    expect(
      loginFailure(
        'outlook',
        'npm error code ENOTFOUND\nnpm error network request to https://registry.npmjs.org/@softeria%2fms-365-mcp-server failed\nnpm error A complete log of this run can be found in: /Users/operator/.npm/_logs/2026-12-12-debug-0.log\n',
      ),
    ).toEqual({ down: true, detail: 'npx could not start the Outlook server: npm error code ENOTFOUND' });
    expect(loginFailure('teams', '')).toEqual({ down: true, detail: 'npx could not start the Teams server' });
    expect(
      loginFailure(
        'teams',
        "Signed in as 'operator@example.com', but the auth cache could not be read back (EACCES: permission denied, open '/Users/operator/Library/Application Support/ms-365-mcp-server/.token-cache.json'), so the sign-in cannot be confirmed as saved.\n",
      ),
    ).toEqual({
      down: true,
      detail:
        "The Teams server signed in but could not save the sign-in: Signed in as 'operator@example.com', but the auth cache could not be read back (EACCES: permission denied, open '[path]'), so the sign-in cannot be confirmed as saved.",
    });
  });
});

describe('how long `--login` waits', () => {
  /** A real wait, for the command to exit, while the console's own timers are faked. */
  const realSetTimeout = globalThis.setTimeout;
  const pause = (ms: number) => new Promise((resolve) => realSetTimeout(resolve, ms));
  let ms365: FakeMicrosoft365 | undefined;

  afterEach(() => {
    vi.useRealTimers();
    for (const pid of ms365?.state().logins ?? []) {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }
  });

  it("waits as long as Microsoft's code lives, 15 minutes from when it shows, then stops and says the code expired", async () => {
    ms365 = await FakeMicrosoft365.start();
    // The code shows a while after the command starts, as when `npx` installs the package first.
    ms365.set({ split: 0, gap: 300 });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let shown!: (prompt: SignInPrompt) => void;
    const prompted = new Promise<SignInPrompt>((resolve) => {
      shown = resolve;
    });
    let settled = false;
    const login = ms365.cli
      .login('teams', 'work', new AbortController().signal, (prompt) => {
        if (prompt.code !== null) shown(prompt);
      })
      .finally(() => {
        settled = true;
      });
    login.catch(() => {});
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect((await prompted).code).toBe('FX7Q2M9KD');

    await vi.advanceTimersByTimeAsync(14 * 60_000);
    await pause(500);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000 + 3_000);
    await expect(login).rejects.toThrow(
      'Teams sign-in did not finish within 15 minutes. That code has expired. Press Connect for a new code.',
    );
  });
});

describe("each app's own sign-in", () => {
  it('keeps the token and selected-account files of each app in a folder of its own', () => {
    expect(microsoftTokenEnv('outlook', '/Users/operator', 'darwin')).toEqual({
      MS365_MCP_TOKEN_CACHE_PATH:
        '/Users/operator/Library/Application Support/ms-365-mcp-server/ops-console-outlook/.token-cache.json',
      MS365_MCP_SELECTED_ACCOUNT_PATH:
        '/Users/operator/Library/Application Support/ms-365-mcp-server/ops-console-outlook/.selected-account.json',
    });
    expect(microsoftTokenEnv('teams', '/Users/operator', 'darwin').MS365_MCP_TOKEN_CACHE_PATH).toBe(
      '/Users/operator/Library/Application Support/ms-365-mcp-server/ops-console-teams/.token-cache.json',
    );
  });

  it("runs the server with the app's preset and token file, so signing one app out leaves the other signed in", async () => {
    const ms365 = await FakeMicrosoft365.start();
    ms365.set({ signedIn: { outlook: true, teams: true } });
    await ms365.cli.logout('outlook', 'work');
    expect(await ms365.cli.verify('outlook', 'work')).toMatchObject({ signedIn: false });
    expect(await ms365.cli.verify('teams', 'work')).toEqual({ signedIn: true, email: 'operator@example.com' });
    expect(ms365.state().runs).toEqual([
      ['-y', '@softeria/ms-365-mcp-server', '--org-mode', '--preset', 'outlook', '--logout'],
      ['-y', '@softeria/ms-365-mcp-server', '--org-mode', '--preset', 'outlook', '--verify-login'],
      ['-y', '@softeria/ms-365-mcp-server', '--org-mode', '--preset', 'teams', '--verify-login'],
    ]);
    expect(ms365.state().tokenFiles).toEqual([
      microsoftTokenEnv('outlook', ms365.home).MS365_MCP_TOKEN_CACHE_PATH,
      microsoftTokenEnv('outlook', ms365.home).MS365_MCP_TOKEN_CACHE_PATH,
      microsoftTokenEnv('teams', ms365.home).MS365_MCP_TOKEN_CACHE_PATH,
    ]);
  });

  it('runs a personal account without org mode, whose work-only scopes Microsoft refuses for it', async () => {
    const ms365 = await FakeMicrosoft365.start();
    await ms365.cli.verify('outlook', 'personal');
    expect(ms365.state().runs).toEqual([
      ['-y', '@softeria/ms-365-mcp-server', '--preset', 'outlook', '--verify-login'],
    ]);
  });
});
