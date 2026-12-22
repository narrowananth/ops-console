import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  type CreateGitHostAccount,
  ErrorCode,
  GitHost,
  type GitHostAccount,
  HostAccountStatus,
  HostAuth,
  type HostSignIn,
  PUBLIC_SERVER,
} from '@ops-console/shared';
import { and, count, eq, isNull } from 'drizzle-orm';
import { ApiError } from '../common/errors';
import { gitHostAccounts, repos } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { KEYCHAIN, type Keychain } from '../keychain/keychain';
import type { HostAccessSource } from './cli-git-hosts';
import type { HostAccess, RunHostEnv } from './host-access';
import { type AccountHost, HOST_SIGN_INS, type HostSignIns } from './host-sign-ins';

type Row = typeof gitHostAccounts.$inferSelect;

/** The Keychain item of a token account (ADR 0005). */
export const tokenKey = (id: string) => `git-host-token:${id}`;

/** A CLI sign-in waits this long for the CLI to print its page and code before answering without them. */
const PROMPT_WAIT_MS = 15_000;

/**
 * Git host accounts: one sign-in on one server each, a pasted token kept in the Keychain or the host CLI's own
 * browser sign-in. A Repo that names one reads and writes its pull requests through it; the adapters ask here for the
 * token at each call, so a removed or replaced account takes effect at once.
 */
@Injectable()
export class GitHostAccountsService implements HostAccessSource, RunHostEnv {
  private readonly logger = new Logger('git-host-accounts');
  /** CLI sign-ins waiting on the operator in the browser, by account. */
  private readonly signingIn = new Map<string, AbortController>();

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(KEYCHAIN) private readonly keychain: Keychain,
    @Inject(HOST_SIGN_INS) private readonly signIns: HostSignIns,
  ) {}

  list(): GitHostAccount[] {
    const rows = this.store.db.select().from(gitHostAccounts).all();
    return rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((row) => this.view(row));
  }

  get(id: string): GitHostAccount {
    return this.view(this.row(id));
  }

  /**
   * A token account is checked against the server first and kept only when the server says who it is. A CLI account
   * starts the CLI's browser sign-in and answers with its page and code as soon as the CLI prints them.
   */
  async create(input: CreateGitHostAccount): Promise<HostSignIn> {
    const host = input.host as AccountHost;
    const duplicate = this.store.db
      .select()
      .from(gitHostAccounts)
      .all()
      .find(
        (row) =>
          row.host === host && row.server === input.server && row.auth === input.auth && row.auth === HostAuth.Cli,
      );
    if (duplicate) throw new ApiError(409, ErrorCode.Duplicate, `The ${input.server} CLI sign-in is already added`);
    const id = crypto.randomUUID();
    if (input.auth === HostAuth.Token) {
      const token = input.token as string;
      const login = await this.signIns.tokenUser(host, input.server, token);
      if (login === null) {
        throw new ApiError(400, ErrorCode.ValidationFailed, `${input.server} refused that token`);
      }
      await this.keychain.set(tokenKey(id), token);
      this.insert({ id, host, server: input.server, auth: HostAuth.Token, login, status: HostAccountStatus.Ok });
      return { account: this.get(id), code: null, url: null };
    }
    const signedIn = await this.signIns.cliUser(host, input.server).catch(() => null);
    if (signedIn !== null) {
      this.insert({
        id,
        host,
        server: input.server,
        auth: HostAuth.Cli,
        login: signedIn,
        status: HostAccountStatus.Ok,
      });
      return { account: this.get(id), code: null, url: null };
    }
    this.insert({
      id,
      host,
      server: input.server,
      auth: HostAuth.Cli,
      login: null,
      status: HostAccountStatus.SigningIn,
    });
    const prompt = await this.startSignIn(id, host, input.server);
    return { account: this.get(id), ...prompt };
  }

  /** Asks the server again who the account is, and keeps what it says. */
  async check(id: string): Promise<GitHostAccount> {
    const row = this.row(id);
    if (this.signingIn.has(id)) return this.view(row);
    try {
      const login =
        row.auth === HostAuth.Token
          ? await this.tokenLogin(row)
          : await this.signIns.cliUser(row.host as AccountHost, row.server);
      this.update(id, {
        login: login ?? row.login,
        status: login === null ? HostAccountStatus.Failed : HostAccountStatus.Ok,
        error: login === null ? this.signedOut(row) : null,
      });
    } catch (error) {
      this.update(id, {
        status: HostAccountStatus.Failed,
        error: error instanceof Error ? error.message : 'the server could not be reached',
      });
    }
    return this.get(id);
  }

  /** Signs a CLI account in again in the browser. */
  async signInAgain(id: string): Promise<HostSignIn> {
    const row = this.row(id);
    if (row.auth !== HostAuth.Cli) {
      throw new ApiError(409, ErrorCode.InvalidState, 'A token account is signed in by pasting a new token');
    }
    this.signingIn.get(id)?.abort();
    this.update(id, { status: HostAccountStatus.SigningIn, error: null });
    const prompt = await this.startSignIn(id, row.host as AccountHost, row.server);
    return { account: this.get(id), ...prompt };
  }

  /** Puts a new token in place of the old one, checked first. */
  async replaceToken(id: string, token: string): Promise<GitHostAccount> {
    const row = this.row(id);
    if (row.auth !== HostAuth.Token) throw new ApiError(409, ErrorCode.InvalidState, 'A CLI account has no token');
    const login = await this.signIns.tokenUser(row.host as AccountHost, row.server, token);
    if (login === null) throw new ApiError(400, ErrorCode.ValidationFailed, `${row.server} refused that token`);
    await this.keychain.set(tokenKey(id), token);
    this.update(id, { login, status: HostAccountStatus.Ok, error: null });
    return this.get(id);
  }

  /** Removes the account and its token; its Repos go back to the host CLI's own sign-in. */
  async remove(id: string): Promise<void> {
    const row = this.row(id);
    this.signingIn.get(id)?.abort();
    this.signingIn.delete(id);
    if (row.auth === HostAuth.Token) await this.keychain.delete(tokenKey(id));
    this.store.write((tx, emit) => {
      tx.update(repos).set({ hostAccountId: null }).where(eq(repos.hostAccountId, id)).run();
      tx.delete(gitHostAccounts).where(eq(gitHostAccounts.id, id)).run();
      emit('git_host_account.changed', { id, account: null });
    });
  }

  /** How an adapter reaches the account's server as it. Each call reads the account again. */
  access(accountId: string, server: string | null): HostAccess {
    return {
      server,
      token: async () => {
        const row = this.row(accountId);
        return row.auth === HostAuth.Token ? this.keychain.get(tokenKey(row.id)) : null;
      },
      env: async (): Promise<Record<string, string>> => {
        const row = this.row(accountId);
        const own = row.server !== PUBLIC_SERVER[row.host as GitHost];
        const token =
          row.auth === HostAuth.Token
            ? await this.keychain.get(tokenKey(row.id))
            : row.login === null
              ? null
              : await this.signIns.cliToken(row.host as AccountHost, row.server, row.login);
        if (token === null) return {};
        if (row.host === GitHost.Github)
          return own ? { GH_ENTERPRISE_TOKEN: token, GH_HOST: row.server } : { GH_TOKEN: token };
        if (row.host === GitHost.Gitlab) return { GITLAB_TOKEN: token, GITLAB_HOST: row.server };
        return {};
      },
    };
  }

  /** A run in the Repo works as its account: the token its host CLI reads. None for the default sign-in or an account that failed its check. */
  async forRepo(repoId: string): Promise<Record<string, string>> {
    const repo = this.store.db
      .select({ account: repos.hostAccountId, server: repos.hostServer })
      .from(repos)
      .where(eq(repos.id, repoId))
      .get();
    if (!repo?.account || !this.usable(repo.account)) return {};
    return this.access(repo.account, repo.server).env();
  }

  /** Who the account is, for the PR pages' "yours": its login when it has one. */
  login(id: string): string | null {
    return this.store.db.select().from(gitHostAccounts).where(eq(gitHostAccounts.id, id)).get()?.login ?? null;
  }

  /** Whether the account last checked out fine. */
  usable(id: string): boolean {
    return (
      this.store.db.select().from(gitHostAccounts).where(eq(gitHostAccounts.id, id)).get()?.status ===
      HostAccountStatus.Ok
    );
  }

  private async tokenLogin(row: Row): Promise<string | null> {
    const token = await this.keychain.get(tokenKey(row.id));
    if (token === null) return null;
    return this.signIns.tokenUser(row.host as AccountHost, row.server, token);
  }

  private signedOut(row: Row): string {
    return row.auth === HostAuth.Token
      ? `${row.server} refused the token, or it is no longer in the Keychain: paste a new one`
      : `The ${row.host} CLI is signed out of ${row.server}: sign in again`;
  }

  /** Runs the CLI's sign-in in the background; answers with the first page and code it prints, or none after a wait. */
  private startSignIn(
    id: string,
    host: AccountHost,
    server: string,
  ): Promise<{ code: string | null; url: string | null }> {
    const abort = new AbortController();
    this.signingIn.set(id, abort);
    return new Promise((resolve) => {
      let answered = false;
      const answer = (prompt: { code: string | null; url: string | null }) => {
        if (answered) return;
        answered = true;
        resolve(prompt);
      };
      const timer = setTimeout(() => answer({ code: null, url: null }), PROMPT_WAIT_MS);
      this.signIns
        .cliLogin(host, server, abort.signal, (prompt) => {
          if (prompt.code !== null || prompt.url !== null) answer(prompt);
        })
        .then(async () => {
          const login = await this.signIns.cliUser(host, server).catch(() => null);
          if (!this.signingIn.has(id) || this.signingIn.get(id) !== abort) return;
          this.update(id, {
            login,
            status: login === null ? HostAccountStatus.Failed : HostAccountStatus.Ok,
            error: login === null ? `The sign-in finished but ${server} does not say who you are` : null,
          });
        })
        .catch((error: unknown) => {
          if (this.signingIn.get(id) !== abort) return;
          this.logger.warn(`${host} sign-in to ${server}: ${error instanceof Error ? error.message : String(error)}`);
          this.update(id, { status: HostAccountStatus.Failed, error: 'The sign-in did not finish: try again' });
        })
        .finally(() => {
          clearTimeout(timer);
          answer({ code: null, url: null });
          if (this.signingIn.get(id) === abort) this.signingIn.delete(id);
        });
    });
  }

  private insert(values: {
    id: string;
    host: GitHost;
    server: string;
    auth: HostAuth;
    login: string | null;
    status: HostAccountStatus;
  }): void {
    this.store.write((tx, emit) => {
      tx.insert(gitHostAccounts)
        .values({ ...values, error: null })
        .run();
      const row = tx.select().from(gitHostAccounts).where(eq(gitHostAccounts.id, values.id)).get() as Row;
      emit('git_host_account.changed', { id: values.id, account: this.view(row) });
    });
  }

  private update(id: string, values: Partial<Pick<Row, 'login' | 'status' | 'error'>>): void {
    this.store.write((tx, emit) => {
      tx.update(gitHostAccounts).set(values).where(eq(gitHostAccounts.id, id)).run();
      const row = tx.select().from(gitHostAccounts).where(eq(gitHostAccounts.id, id)).get();
      if (row) emit('git_host_account.changed', { id, account: this.view(row) });
    });
  }

  private row(id: string): Row {
    const row = this.store.db.select().from(gitHostAccounts).where(eq(gitHostAccounts.id, id)).get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'no such Git host account');
    return row;
  }

  private view(row: Row): GitHostAccount {
    const used = this.store.db
      .select({ n: count() })
      .from(repos)
      .where(and(eq(repos.hostAccountId, row.id), isNull(repos.removedAt)))
      .get();
    return {
      id: row.id,
      host: row.host,
      server: row.server,
      login: row.login,
      auth: row.auth,
      status: row.status,
      error: row.error,
      repo_count: used?.n ?? 0,
      created_at: row.createdAt,
    };
  }
}
