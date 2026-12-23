import { setDefaultAutoSelectFamily, setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { Agent, EnvHttpProxyAgent, setGlobalDispatcher } from 'undici';

/** How long one address family may take to connect before the other is tried too (Happy Eyeballs). */
const FAMILY_ATTEMPT_MS = 300;

/** The proxy the console's own requests go through, from the environment, or null for none. */
export function outboundProxy(env: NodeJS.ProcessEnv): string | null {
  return env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || null;
}

/**
 * The console's own fetches (GitHub, Datadog, updates, agent accounts) honour `HTTPS_PROXY`, `HTTP_PROXY` and
 * `NO_PROXY` as set by the service manager or `service.env`, speak HTTP/1.1, and try IPv4 and IPv6 side by side so a
 * dead IPv6 route costs 300 ms, not a timeout. Returns the proxy in use.
 */
export function configureOutboundHttp(env: NodeJS.ProcessEnv = process.env): string | null {
  setDefaultAutoSelectFamily(true);
  setDefaultAutoSelectFamilyAttemptTimeout(FAMILY_ATTEMPT_MS);
  const proxy = outboundProxy(env);
  const connect = { autoSelectFamily: true, autoSelectFamilyAttemptTimeout: FAMILY_ATTEMPT_MS };
  setGlobalDispatcher(
    proxy === null
      ? new Agent({ allowH2: false, connect })
      : new EnvHttpProxyAgent({
          allowH2: false,
          connect,
          httpProxy: env.HTTP_PROXY || env.http_proxy || proxy,
          httpsProxy: proxy,
          // The relay, CLIProxy and the bridges live on this machine and never go through a proxy.
          noProxy: ['localhost', '127.0.0.1', '::1', env.NO_PROXY || env.no_proxy || ''].filter(Boolean).join(','),
        }),
  );
  return proxy;
}
