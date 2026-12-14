import { validationFailed } from '../common/errors';
import { reasonOf } from './hosted-mcp';

const HEALTH_TIMEOUT_MS = 10_000;

export const JENKINS_NO_PLUGIN =
  'This Jenkins has no MCP Server plugin. Install it from Manage Jenkins › Plugins; it needs Jenkins 2.541.3 or later.';

/**
 * The Jenkins root the operator typed, with its context path and without a closing slash; 400 `validation_failed` for
 * anything but `http` or `https`, or a URL with a user, password, query or fragment. The message never repeats it.
 */
export function jenkinsUrl(typed: string): string {
  let url: URL;
  try {
    url = new URL(typed);
  } catch {
    throw validationFailed('the Jenkins URL must start with http:// or https://');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw validationFailed('the Jenkins URL must start with http:// or https://');
  }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' || typed.includes('#')) {
    throw validationFailed('the Jenkins URL cannot hold a user, password, query or fragment');
  }
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}

/**
 * Reads the plugin's `/mcp-health`, which needs no sign-in: null when it answers 200, else why the Jenkins cannot be
 * used. No credential is sent, and a redirect is not followed.
 */
export async function jenkinsHealth(url: string, signal?: AbortSignal): Promise<string | null> {
  const timeout = AbortSignal.timeout(HEALTH_TIMEOUT_MS);
  let status: number;
  try {
    const response = await fetch(`${url}/mcp-health`, {
      redirect: 'manual',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    status = response.status;
    await response.body?.cancel();
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    return `Jenkins at ${new URL(url).host} did not answer: ${reasonOf(error)}`;
  }
  if (status === 200) return null;
  if (status === 404) return JENKINS_NO_PLUGIN;
  if (status === 503) return 'Jenkins is shutting down; try again';
  return `Jenkins answered HTTP ${status} at /mcp-health`;
}

/** The `Authorization` value the server is started with: HTTP Basic, the username and the API token. */
export const jenkinsHeader = (username: string, token: string): string =>
  `Basic ${Buffer.from(`${username}:${token}`).toString('base64')}`;
