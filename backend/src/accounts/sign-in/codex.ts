import { type CodexTokens, OPENAI_AUTH, refreshTokens, startBrowserSignIn, startDeviceSignIn } from './codex-oauth';
import type { PendingSignIn, ProviderSignIn, ProviderTokens, SignInEndpoints } from './provider-sign-in';

const BROWSER_MS = 5 * 60_000;

/** Endpoint keys: `authBase` (https://auth.openai.com) and `callbackPort` (1455; OpenAI's client also allows 1457, tried when 1455 is taken). */
const endpointsOf = (given?: SignInEndpoints) => ({
  authBase: typeof given?.authBase === 'string' ? given.authBase : OPENAI_AUTH.authBase,
  callbackPort: typeof given?.callbackPort === 'number' ? given.callbackPort : OPENAI_AUTH.callbackPort,
});

const toProvider = (tokens: CodexTokens): ProviderTokens => ({
  access_token: tokens.access_token,
  refresh_token: tokens.refresh_token,
  expires_at: tokens.expires_at,
  email: tokens.email,
  plan: tokens.plan,
  account_id: tokens.chatgpt_account_id,
  extra: tokens.id_token ? { id_token: tokens.id_token } : {},
});

const nothingToPaste = () => {};

/** `done` as the console's tokens; a cancelled sign-in nobody awaits must not end the daemon. */
function mapped(done: Promise<CodexTokens>): Promise<ProviderTokens> {
  const next = done.then(toProvider);
  next.catch(() => {});
  return next;
}

/** A ChatGPT account for Codex: OpenAI's browser sign-in, or a device code entered on any device. */
export const CODEX_SIGN_IN: ProviderSignIn = {
  modes: ['browser', 'link'],
  async start(mode, options): Promise<PendingSignIn> {
    const endpoints = endpointsOf(options.endpoints);
    if (mode === 'link') {
      const device = await startDeviceSignIn({ endpoints });
      return {
        url: device.verificationUrl,
        code: device.userCode,
        paste: false,
        expiresAt: device.expiresAt,
        done: mapped(device.done),
        submit: nothingToPaste,
        cancel: device.cancel,
      };
    }
    const browser = await startBrowserSignIn({ endpoints, timeoutMs: BROWSER_MS });
    return {
      url: browser.url,
      code: null,
      paste: false,
      expiresAt: new Date(Date.now() + BROWSER_MS).toISOString(),
      done: mapped(browser.done),
      submit: nothingToPaste,
      cancel: browser.cancel,
    };
  },
  async refresh(tokens, options) {
    if (tokens.refresh_token === null) throw new Error('the ChatGPT sign-in holds no refresh token');
    const next = await refreshTokens(tokens.refresh_token, { endpoints: endpointsOf(options.endpoints) });
    return toProvider(next);
  },
};
