/** What a run asks of MCP Servers before it starts. Its own file, so the agent loads no MCP code to name it. */
export const SIGN_IN_CHECKS = Symbol('SIGN_IN_CHECKS');

export interface SignInChecks {
  /**
   * The servers a run on the account `accountId` starts, all but `except`, whose sign-in needs signing in again for
   * that account. A Signed-in check under two minutes old answers; an older one is run, and the run waits on it for
   * `waitMs` at most.
   */
  needsSignIn(accountId: string, except: string[], waitMs?: number): Promise<{ name: string; label: string }[]>;
}
