import type { ChildProcess } from 'node:child_process';
import { type AwsProfile, type AwsSsoProfile, ErrorCode } from '@ops-console/shared';
import { z } from 'zod';
import { LOGIN_TIMEOUT_MS } from '../claude-cli/claude-cli';
import { ApiError } from '../common/errors';
import { execProgram, findOnPath, openExternal } from '../common/platform';
import { appendSsoProfile, awsConfigFile } from './aws-sso-profile';

const run = execProgram;

const INSTALL_TIMEOUT_MS = 10 * 60_000;
/** `bkt api /user` answers in under a second; one that has not by now is not going to. */
const BITBUCKET_USER_TIMEOUT_MS = 10_000;
/** A signed-in Bitbucket nickname is reused this long: the Connect flow and each check read it. */
const BITBUCKET_USER_KEPT_MS = 10 * 60_000;

/** What a browser sign-in printed for the operator: the page to open and, for a device sign-in, the code to enter. */
export type SignInPrompt = { code: string | null; url: string | null };

/**
 * `gh` prints "One-time code (ABCD-1234) copied to clipboard", or "First copy your one-time code: ABCD-1234"; `az login
 * --use-device-code` prints "enter the code ABCDEFGHI".
 */
const ONE_TIME_CODE = /(?:one-time code|enter the code)\W+([A-Z0-9]{4}-[A-Z0-9]{4}|[A-Z0-9]{8,9})\b/i;
const SIGN_IN_URL = /https:\/\/[^\s"'<>]+/;

export const CONNECTOR_TOOLS = Symbol('CONNECTOR_TOOLS');

/** The outside tools Connectors ride on. Tests replace them with a scripted fake. Every method throws when the tool fails. */
export interface ConnectorTools {
  datadogStatus(): Promise<{ signedIn: boolean; org: string | null }>;
  /**
   * Each login ends when the operator finishes in the browser, or on `signal`. Without a terminal a CLI may only print
   * its sign-in page; `onPrompt` gets the page and any one-time code, so the drawer can show them.
   */
  datadogLogin(site: string, signal: AbortSignal, onPrompt: (prompt: SignInPrompt) => void): Promise<void>;
  /** Whether this `pup` can serve an MCP Server (`pup mcp serve`). */
  datadogHasMcp(): Promise<boolean>;
  /** The signed-in login, or `null` when `gh` is signed out; with `token`, the login that token signs in as. */
  githubUser(token?: string): Promise<string | null>;
  githubLogin(signal: AbortSignal, onPrompt: (prompt: SignInPrompt) => void): Promise<void>;
  /** The token of the `gh` sign-in, or `null` when `gh` is signed out. */
  githubToken(): Promise<string | null>;
  gitlabUser(host: string): Promise<string | null>;
  gitlabLogin(host: string, signal: AbortSignal, onPrompt: (prompt: SignInPrompt) => void): Promise<void>;
  /**
   * The Bitbucket Cloud nickname `bkt` is signed in as, or `null` when it is signed out. Kept 10 minutes, since each
   * read may wait on macOS; `fresh` asks `bkt` again.
   */
  bitbucketUser(options?: { fresh?: boolean }): Promise<string | null>;
  bitbucketLogin(signal: AbortSignal, onPrompt: (prompt: SignInPrompt) => void): Promise<void>;
  /** Who the `slashdocs` CLI is signed in as, or `null` when it is signed out or has no server. */
  slashdocsUser(): Promise<{ email: string; name: string | null } | null>;
  /** `slashdocs auth login`, to `server` or, when `null`, the CLI's active one. */
  slashdocsLogin(server: string | null, signal: AbortSignal, onPrompt: (prompt: SignInPrompt) => void): Promise<void>;
  /** Whether `aws` answers `sts get-caller-identity` for the profile. Any failure reads as signed out. */
  awsSignedIn(profile: string): Promise<boolean>;
  /** The account and ARN `sts get-caller-identity` answers for the profile; null for any failure, as `awsSignedIn`. */
  awsIdentity(profile: string): Promise<{ account: string; arn: string } | null>;
  /** Whether the profile is an IAM Identity Center one, which `aws sso login` can sign in. */
  awsIsSso(profile: string): Promise<boolean>;
  /** The AWS CLI's version such as `2.32.0`; null when `aws` prints none. */
  awsVersion(): Promise<string | null>;
  /** The profiles in the AWS config, `default` first, then A to Z, each with its region when it names one. */
  awsProfiles(): Promise<AwsProfile[]>;
  /** Adds an IAM Identity Center profile to the AWS config; 409 `duplicate` when its name is taken there. */
  awsAddSsoProfile(input: AwsSsoProfile): Promise<void>;
  /** The browser sign-in: `aws sso login` for an Identity Center profile, `aws login` for any other. */
  awsLogin(
    profile: string,
    region: string,
    kind: 'sso' | 'console',
    signal: AbortSignal,
    onPrompt: (prompt: SignInPrompt) => void,
  ): Promise<void>;
  /** The names of the log groups the profile sees in the region. */
  awsLogGroups(profile: string, region: string): Promise<string[]>;
  /** Opens a page in the operator's browser. */
  openPage(url: string): Promise<void>;
  /** Whether a command is on the PATH. */
  installed(command: string): Promise<boolean>;
  /** One `brew install <formula…>`. */
  install(formulas: string[]): Promise<void>;
}

const datadogStatusSchema = z.object({ authenticated: z.boolean(), org: z.string().nullish() }).loose();

export type ToolBins = {
  pup: string;
  gh: string;
  glab: string;
  bkt: string;
  slashdocs: string;
  aws: string;
};

const callerIdentitySchema = z.object({ Account: z.string(), Arn: z.string() }).loose();

const logGroupsSchema = z.object({ logGroups: z.array(z.object({ logGroupName: z.string() }).loose()) }).loose();

/** Errors name the tool only: output may hold tokens. */
export class CliConnectorTools implements ConnectorTools {
  constructor(
    private readonly bins: ToolBins = {
      pup: 'pup',
      gh: 'gh',
      glab: 'glab',
      bkt: 'bkt',
      slashdocs: 'slashdocs',
      aws: 'aws',
    },
  ) {}

  async datadogStatus(): Promise<{ signedIn: boolean; org: string | null }> {
    const out = await this.exec(this.bins.pup, ['auth', 'status'], 'pup auth status', [0, 1]);
    const status = datadogStatusSchema.parse(JSON.parse(out));
    return { signedIn: status.authenticated, org: status.org ?? null };
  }

  async datadogLogin(site: string, signal: AbortSignal, onPrompt: (prompt: SignInPrompt) => void): Promise<void> {
    await this.exec(this.bins.pup, ['auth', 'login', '--site', site], 'pup auth login', [0], {
      signal,
      login: true,
      onPrompt,
    });
  }

  async datadogHasMcp(): Promise<boolean> {
    try {
      await run(this.bins.pup, ['mcp', '--help']);
      return true;
    } catch {
      return false;
    }
  }

  async githubUser(token?: string): Promise<string | null> {
    try {
      const { stdout } = await run(
        this.bins.gh,
        ['api', 'user', '--jq', '.login'],
        token === undefined ? {} : { env: { ...process.env, GH_TOKEN: token } },
      );
      return stdout.trim() || null;
    } catch (error) {
      if (typeof (error as { code?: unknown }).code === 'number') return null;
      throw new ApiError(502, ErrorCode.UpstreamFailed, '`gh api user` failed');
    }
  }

  async githubLogin(signal: AbortSignal, onPrompt: (prompt: SignInPrompt) => void): Promise<void> {
    // `--clipboard` copies the one-time code; the drawer shows it too.
    await this.exec(
      this.bins.gh,
      ['auth', 'login', '--web', '--hostname', 'github.com', '--git-protocol', 'ssh', '--skip-ssh-key', '--clipboard'],
      'gh auth login',
      [0],
      { signal, login: true, onPrompt },
    );
  }

  async githubToken(): Promise<string | null> {
    try {
      const { stdout } = await run(this.bins.gh, ['auth', 'token', '--hostname', 'github.com']);
      return stdout.trim() || null;
    } catch (error) {
      if (typeof (error as { code?: unknown }).code === 'number') return null;
      throw new ApiError(502, ErrorCode.UpstreamFailed, '`gh auth token` failed');
    }
  }

  async gitlabUser(host: string): Promise<string | null> {
    try {
      const { stdout } = await run(this.bins.glab, ['api', 'user', '--hostname', host]);
      const user = z.object({ username: z.string() }).safeParse(JSON.parse(stdout));
      return user.success ? user.data.username : null;
    } catch (error) {
      if (typeof (error as { code?: unknown }).code === 'number') return null;
      throw new ApiError(502, ErrorCode.UpstreamFailed, '`glab api user` failed');
    }
  }

  async slashdocsUser(): Promise<{ email: string; name: string | null } | null> {
    try {
      const { stdout } = await run(this.bins.slashdocs, ['auth', 'whoami', '--json'], { timeout: 30_000 });
      const who = z
        .object({ user: z.object({ email: z.string(), name: z.string().nullish() }).loose() })
        .loose()
        .safeParse(JSON.parse(stdout));
      return who.success ? { email: who.data.user.email, name: who.data.user.name ?? null } : null;
    } catch (error) {
      // Signed out, or no server yet: `whoami` exits 1.
      if (typeof (error as { code?: unknown }).code === 'number') return null;
      throw new ApiError(502, ErrorCode.UpstreamFailed, '`slashdocs auth whoami` failed');
    }
  }

  async slashdocsLogin(
    server: string | null,
    signal: AbortSignal,
    onPrompt: (prompt: SignInPrompt) => void,
  ): Promise<void> {
    await this.exec(this.bins.slashdocs, ['auth', 'login', ...(server ? [server] : [])], 'slashdocs auth login', [0], {
      signal,
      login: true,
      onPrompt,
    });
  }

  async gitlabLogin(host: string, signal: AbortSignal, onPrompt: (prompt: SignInPrompt) => void): Promise<void> {
    // Every flag answers a prompt `glab` would otherwise ask, leaving only the browser step.
    const registries = [host, `${host}:443`, `registry.${host}`].join(',');
    await this.exec(
      this.bins.glab,
      [
        'auth',
        'login',
        '--hostname',
        host,
        '--web',
        '--git-protocol',
        'ssh',
        '--container-registry-domains',
        registries,
      ],
      'glab auth login',
      [0],
      { signal, login: true, onPrompt },
    );
  }

  /** The nickname `bkt` signed in as, with when it was read; a sign-in or a signed-out read drops it. */
  private bitbucketKept: { nickname: string; at: number } | null = null;

  async bitbucketUser(options: { fresh?: boolean } = {}): Promise<string | null> {
    if (!options.fresh && this.bitbucketKept && Date.now() - this.bitbucketKept.at < BITBUCKET_USER_KEPT_MS) {
      return this.bitbucketKept.nickname;
    }
    this.bitbucketKept = null;
    try {
      const { stdout } = await run(this.bins.bkt, ['api', '/user'], { timeout: BITBUCKET_USER_TIMEOUT_MS });
      const user = z.object({ nickname: z.string() }).safeParse(JSON.parse(stdout));
      if (user.success) this.bitbucketKept = { nickname: user.data.nickname, at: Date.now() };
      return user.success ? user.data.nickname : null;
    } catch (error) {
      if (typeof (error as { code?: unknown }).code === 'number') return null;
      throw new ApiError(502, ErrorCode.UpstreamFailed, '`bkt api /user` failed');
    }
  }

  async bitbucketLogin(signal: AbortSignal, onPrompt: (prompt: SignInPrompt) => void): Promise<void> {
    this.bitbucketKept = null;
    await this.exec(
      this.bins.bkt,
      ['auth', 'login', 'https://bitbucket.org', '--kind', 'cloud', '--web'],
      'bkt auth login',
      [0],
      { signal, login: true, onPrompt },
    );
  }

  async awsSignedIn(profile: string): Promise<boolean> {
    try {
      await run(this.bins.aws, ['sts', 'get-caller-identity', '--profile', profile], { timeout: 30_000 });
      return true;
    } catch {
      // The CLI documents no exit code for an expired session, so any failure reads as signed out.
      return false;
    }
  }

  async awsIdentity(profile: string): Promise<{ account: string; arn: string } | null> {
    try {
      const args = ['sts', 'get-caller-identity', '--profile', profile, '--output', 'json'];
      const { stdout } = await run(this.bins.aws, args, { timeout: 30_000 });
      const identity = callerIdentitySchema.parse(JSON.parse(stdout));
      return { account: identity.Account, arn: identity.Arn };
    } catch {
      // Any failure reads as signed out, as `awsSignedIn` does.
      return null;
    }
  }

  async awsIsSso(profile: string): Promise<boolean> {
    for (const key of ['sso_session', 'sso_start_url']) {
      try {
        const { stdout } = await run(this.bins.aws, ['configure', 'get', key, '--profile', profile], {
          timeout: 30_000,
        });
        if (stdout.trim() !== '') return true;
      } catch {
        // An unset key exits 1.
      }
    }
    return false;
  }

  async awsVersion(): Promise<string | null> {
    try {
      // The CLI prints its version on stdout, and on stderr before version 2.
      const { stdout, stderr } = await run(this.bins.aws, ['--version'], { timeout: 30_000 });
      return /aws-cli\/(\d+(?:\.\d+)*)/.exec(`${stdout}${stderr}`)?.[1] ?? null;
    } catch {
      return null;
    }
  }

  async awsProfiles(): Promise<AwsProfile[]> {
    let names: string[];
    try {
      const { stdout } = await run(this.bins.aws, ['configure', 'list-profiles'], { timeout: 30_000 });
      names = stdout
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
    } catch {
      throw new ApiError(502, ErrorCode.UpstreamFailed, '`aws configure list-profiles` failed');
    }
    const regionOf = async (profile: string): Promise<string | null> => {
      try {
        const { stdout } = await run(this.bins.aws, ['configure', 'get', 'region', '--profile', profile], {
          timeout: 30_000,
        });
        return stdout.trim() || null;
      } catch {
        // An unset key exits 1.
        return null;
      }
    };
    const sorted = [...new Set(names)].sort((a, b) =>
      a === 'default' ? -1 : b === 'default' ? 1 : a.localeCompare(b),
    );
    return Promise.all(sorted.map(async (name) => ({ name, region: await regionOf(name) })));
  }

  awsAddSsoProfile(input: AwsSsoProfile): Promise<void> {
    return appendSsoProfile(awsConfigFile(), input);
  }

  async awsLogin(
    profile: string,
    region: string,
    kind: 'sso' | 'console',
    signal: AbortSignal,
    onPrompt: (prompt: SignInPrompt) => void,
  ): Promise<void> {
    const args =
      kind === 'sso' ? ['sso', 'login', '--profile', profile] : ['login', '--profile', profile, '--region', region];
    await this.exec(this.bins.aws, args, `aws ${args.slice(0, kind === 'sso' ? 2 : 1).join(' ')}`, [0], {
      signal,
      login: true,
      onPrompt,
    });
  }

  async awsLogGroups(profile: string, region: string): Promise<string[]> {
    const args = ['logs', 'describe-log-groups', '--profile', profile, '--region', region, '--output', 'json'];
    try {
      const { stdout } = await run(this.bins.aws, args, { maxBuffer: 50 * 1024 * 1024, timeout: 60_000 });
      return logGroupsSchema.parse(JSON.parse(stdout)).logGroups.map((group) => group.logGroupName);
    } catch {
      throw new ApiError(502, ErrorCode.UpstreamFailed, '`aws logs describe-log-groups` failed');
    }
  }

  async openPage(url: string): Promise<void> {
    await openExternal(url);
  }

  async installed(command: string): Promise<boolean> {
    return findOnPath(command) !== null;
  }

  async install(formulas: string[]): Promise<void> {
    try {
      await run('brew', ['install', ...formulas], {
        env: { ...process.env, HOMEBREW_NO_AUTO_UPDATE: '1', NONINTERACTIVE: '1' },
        maxBuffer: 10 * 1024 * 1024,
        timeout: INSTALL_TIMEOUT_MS,
      });
    } catch {
      throw new ApiError(502, ErrorCode.UpstreamFailed, `\`brew install ${formulas.join(' ')}\` failed`);
    }
  }

  private async exec(
    bin: string,
    args: string[],
    what: string,
    exitCodes: number[],
    options: { signal?: AbortSignal; login?: boolean; onPrompt?: (prompt: SignInPrompt) => void } = {},
  ): Promise<string> {
    try {
      const pending = run(bin, args, {
        maxBuffer: 10 * 1024 * 1024,
        signal: options.signal,
        timeout: options.login ? LOGIN_TIMEOUT_MS : 30_000,
      });
      pending.child.stdin?.end();
      if (options.onPrompt) watchPrompt(pending.child, options.onPrompt);
      return (await pending).stdout;
    } catch (error) {
      const { code, stdout } = error as { code?: unknown; stdout?: unknown };
      if (typeof code === 'number' && exitCodes.includes(code) && typeof stdout === 'string') return stdout;
      throw new ApiError(502, ErrorCode.UpstreamFailed, `\`${what}\` failed`);
    }
  }
}

/** Calls `onPrompt` each time the output names a new sign-in page or code. */
export function watchPrompt(child: ChildProcess, onPrompt: (prompt: SignInPrompt) => void): void {
  let output = '';
  let last: SignInPrompt = { code: null, url: null };
  const read = (chunk: unknown) => {
    output += String(chunk);
    const prompt = { code: ONE_TIME_CODE.exec(output)?.[1] ?? null, url: SIGN_IN_URL.exec(output)?.[0] ?? null };
    if (prompt.code === last.code && prompt.url === last.url) return;
    last = prompt;
    onPrompt(prompt);
  };
  child.stdout?.on('data', read);
  child.stderr?.on('data', read);
}
