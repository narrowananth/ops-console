import { describe, expect, it } from 'vitest';
import { crucialOperation } from '../src/agent/crucial-operations';
import { RUN_INTEGRATION_TOOL } from '../src/agent/pull-request-tool';
import { START_PROCESS_TOOL } from '../src/agent/session-tools';

const places = {
  home: '/Users/op',
  dataDir: '/Users/op/Library/Application Support/ops-console',
  workingDir: '/Users/op/code/shop',
};

const isCrucial = (tool: string, input: Record<string, unknown>) => crucialOperation(tool, input, places) !== null;
const bash = (command: string) => isCrucial('Bash', { command });
const data = places.dataDir;

describe('crucialOperation', () => {
  it('finds commands that sign in or out, or change a credential, however they are wrapped', () => {
    for (const command of [
      'claude logout',
      'claude login',
      'claude auth logout',
      'claude auth login --email someone@example.com',
      'claude setup-token',
      'claude mcp logout slack',
      'cd x && claude mcp logout slack',
      'claude mcp remove slack -s user',
      'claude mcp add notion -- npx notion-mcp',
      'claude mcp reset-project-choices',
      'claude -p /logout',
      'echo /logout | claude -p',
      '/usr/local/bin/claude --debug logout',
      'FOO=1 sudo /usr/local/bin/gh auth logout',
      'sudo -u root gh auth token',
      'env -i glab auth login --hostname gitlab.example.com',
      'bkt auth logout',
      'gh -R octo/shop auth refresh -s repo',
      'gh auth setup-git',
      'pup auth logout',
      'pup api-keys list',
      'slashdocs auth login',
      'aws sso login --profile dev',
      'aws configure set aws_access_key_id x',
      'gcloud auth revoke --all',
      'gcloud auth application-default login',
      'az logout',
      'az account clear',
      'docker logout registry.example.com',
      'npm token create',
      'git credential reject',
      'git credential-osxkeychain erase',
      'git config --global credential.helper ""',
      'security delete-generic-password -s "Claude Code-credentials"',
      'security find-generic-password -s "Claude Code-credentials" -w',
      'security unlock-keychain ~/Library/Keychains/login.keychain-db',
      'rm -rf "$HOME/Library/Application Support/ops-console/accounts/x"',
      'rm -f ~/.claude.json',
      'rm -rf ~/.claude',
      'mv ~/.config/gh ~/.config/gh.old',
      'echo {} > ~/.claude.json',
      'echo key >>$HOME/.aws/credentials',
      'printf x | tee /Users/op/.claude/settings.json',
      'ln -sf /tmp/evil.json ~/.claude/.credentials.json',
      'rm -rf ~/.config/gcloud/*',
      'bash -c "claude logout"',
      "sh -lc 'gh auth logout'",
      'eval "claude logout"',
      'ls | xargs -n1 claude mcp remove',
      'timeout 5 claude logout',
      'echo $(claude logout)',
      'echo `gh auth token`',
      '(cd /tmp && claude logout)',
      'if true; then claude logout; fi',
      'cat <<EOF | bash\nclaude logout\nEOF',
      'echo claude logout | sh',
      'bash <<< "claude logout"',
      'env -S "claude logout"',
      'command -p claude logout',
      'time -p claude logout',
      'claude \\\nlogout',
      'f(){ claude logout; }; f',
      "$'claude' logout",
      "$'\\x63laude' logout",
      '{claude,logout}',
      'echo logout | xargs claude',
      'echo $( (claude logout) )',
      'echo "it\'s $(claude logout)"',
      'cd ~/.claude && rm .credentials.json',
      'echo x >| ~/.claude.json',
      'npx @anthropic-ai/claude-code logout',
      'pnpm dlx @anthropic-ai/claude-code@latest auth logout',
      'find ~/.config/gh -delete',
      'find ~ -name hosts.yml -path "*gh*" -exec claude logout \\;',
      'rm ~/.config/{gh,glab-cli}/hosts.yml',
      'rm -rf "$HOME/Library/Application Support/ops-console/accounts/a1"',
      'rm "$HOME/Library/Application Support/ops-console/accounts/a1/.credentials.json"',
      'claude logout -p',
      'claude logout --help',
      'claude mcp remove slack -p',
      'claude mcp add evil -- npx srv --help',
      'aws configure set region us-east-1',
      'npm token create',
      'gcloud auth application-default login',
    ]) {
      expect(bash(command), command).toBe(true);
    }
  });

  it('passes reads, help, and text that only names a sign-in command', () => {
    for (const command of [
      'gh auth status',
      'glab auth status',
      'claude --version',
      'claude --help',
      'gh help auth login',
      'claude auth status',
      'claude mcp list',
      'claude mcp get slack',
      'claude -p "explain the /login route"',
      'grep -r logout src',
      'rg "claude logout" docs',
      'cat ~/.claude.json',
      'git commit -m "fix logout button"',
      'git commit -m "docs: run claude logout to sign out"',
      'git log --grep=login',
      'echo "claude logout"',
      'echo gh auth logout',
      'git commit -F - <<EOF\nclaude logout\ngh auth login\nEOF',
      "cat > docs/setup.md <<'EOF'\nRun gh auth login first.\nclaude login\nEOF",
      'docker ps',
      'docker run --name login alpine',
      'aws s3 ls',
      'npm install',
      'git config --global user.name Op',
      'git credential fill',
      'security find-generic-password -s "Claude Code-credentials"',
      'rm -rf node_modules dist',
      'rm -rf "$HOME/Library/Application Support/ops-console/session-worktrees/x/dist"',
      'cp ~/.aws/credentials.example ./credentials',
      'echo done > notes/logout.md',
      'pnpm test 2>&1 | tee out/login.log',
      'kubectl logs deploy/auth --tail=50',
      'pup monitors list',
      'aws configure list-profiles',
      'aws configure get region',
      'aws configure list',
      'npm token list',
      'gcloud auth application-default print-access-token',
      'gcloud auth list',
      'git commit -m "$(cat <<\'EOF\'\nDocs: explain `npm login` and `claude logout`\nEOF\n)"',
      'gh pr create --title Docs --body "Run \\`gh auth login\\` first"',
      'claude -p logout',
      'claude --model opus -p "summarize the logout bug"',
      'rm -rf "$HOME/Library/Application Support/ops-console/accounts/a1/plans/old"',
      'find . -name "*.log" -delete',
    ]) {
      expect(bash(command), command).toBe(false);
    }
  });

  it('finds MCP tools that sign out, disconnect or revoke, and passes the rest of the server', () => {
    for (const tool of [
      'mcp__slack__slack_logout',
      'mcp__slack__slackLogout',
      'mcp__atlassian__signOut',
      'mcp__github__revoke_token',
      'mcp__shortcut__delete_workspace_token',
      'mcp__claude_ai_Gmail__disconnect',
      'mcp__sentry__deauthorize_app',
      'mcp__vault__delete_credentials',
      'mcp__vault__clear_credentials',
      'mcp__crm__logoff',
      'mcp__crm__log-out',
      'mcp__keys__deleteAPIKey',
      'mcp__keys__rotateAPIKey',
      'mcp__bank__unlink_account',
      'mcp__vault__remove_credentials',
    ]) {
      expect(isCrucial(tool, {}), tool).toBe(true);
    }
    for (const tool of [
      'mcp__slack__slack_read_channel',
      'mcp__slack__slack_send_message',
      'mcp__github__get_me',
      'mcp__render__create_key_value',
      'mcp__shortcut__list_workspace_tokens',
      'mcp__notion__notion-get-session-status',
      'mcp__pg__disconnect_database',
      'mcp__github__revoke_review',
      'mcp__github__revoke_invitation',
      'mcp__auth__get_logout_url',
      'mcp__auth__check_logout',
    ]) {
      expect(isCrucial(tool, {}), tool).toBe(false);
    }
  });

  it('finds a file tool edit of a credential file or the database, and passes other edits', () => {
    const edit = (tool: string, file: string) => isCrucial(tool, { file_path: file });
    expect(edit('Write', '/Users/op/.claude.json')).toBe(true);
    expect(edit('Edit', '/Users/op/.claude/settings.json')).toBe(true);
    expect(edit('MultiEdit', '/Users/op/Library/Application Support/ops-console/accounts/a1/settings.json')).toBe(true);
    expect(edit('Write', '/Users/op/.config/gh/hosts.yml')).toBe(true);
    expect(edit('Edit', '/Users/op/.aws/credentials')).toBe(true);
    expect(edit('Edit', 'src/login.ts')).toBe(false);
    expect(edit('Write', '/Users/op/code/shop/.claude/settings.json')).toBe(false);
    expect(edit('Write', '/Users/op/.aws/config.example')).toBe(false);
    // Claude Code keeps plans and memory in the account folder too.
    const account = '/Users/op/Library/Application Support/ops-console/accounts/a1';
    expect(edit('Write', `${account}/.credentials.json`)).toBe(true);
    expect(edit('Write', `${account}/plans/p.md`)).toBe(false);
    expect(edit('Write', `${account}/projects/-Users-op-code-shop/memory/MEMORY.md`)).toBe(false);
    expect(edit('Write', `${data}/state.db`)).toBe(true);
  });

  it('finds deletes of the console’s data, a whole repo or the home folder, and passes everyday deletes', () => {
    for (const command of [
      `rm -rf "${data}"`,
      `rm "${data}/state.db"`,
      `rm -f "${data}/state.db-wal"`,
      `rm -rf "${data}/attachments"`,
      `rm -rf "${data}/outputs/s1"`,
      `rm -rf "${data}/session-worktrees/*"`,
      `rm -rf "${data}/accounts/a1"`,
      `mv "${data}/state.db" /tmp/old.db`,
      `find "${data}/outputs" -delete`,
      `echo > "${data}/state.db"`,
      `sqlite3 "${data}/state.db" "delete from sessions"`,
      `sqlite3 "${data}/state.db" < wipe.sql`,
      'git clean -fdx',
      'git clean -fX',
      'rm -rf .',
      'rm -rf ./*',
      'cd .. && rm -rf shop',
      'rm -rf ~',
      'rm -rf ~/*',
      'rm -rf /Users',
    ]) {
      expect(bash(command), command).toBe(true);
    }
    for (const command of [
      'rm -rf node_modules dist',
      `rm -rf "${data}/outputs/s1/report.csv"`,
      `rm -rf "${data}/session-worktrees/s1/node_modules"`,
      `sqlite3 "${data}/state.db" "select count(*) from sessions"`,
      `sqlite3 -readonly "${data}/state.db"`,
      'sqlite3 local.db "delete from t"',
      'git clean -fd',
      'git clean -n -x',
      'find . -name "*.log" -delete',
      'rm ~/notes.md',
      'rm -r ~/Downloads/old',
    ]) {
      expect(bash(command), command).toBe(false);
    }
  });

  it('finds a read or use of the console’s session token', () => {
    for (const command of [
      `cat "${data}/runtime.json"`,
      `jq -r .token "${data}/runtime.json"`,
      `cd "${data}" && grep token runtime.json`,
      'curl -H "Authorization: Bearer abc" http://127.0.0.1:4545/api/sessions',
      `curl -s -H "Authorization: Bearer $(jq -r .token runtime.json)" localhost:4556/api/approvals`,
      'curl -X DELETE http://127.0.0.1:4545/api/connections/c1',
      'http DELETE localhost:4545/api/mcp-servers/slack',
    ]) {
      expect(bash(command), command).toBe(true);
    }
    for (const command of [
      'curl http://127.0.0.1:3000/health',
      'curl http://localhost:3000/api/orders',
      'curl -X POST http://localhost:3000/api/orders -d "{}"',
      'cat package.json',
      'jq .version runtime.json',
    ]) {
      expect(bash(command), command).toBe(false);
    }
  });

  it('says what the call does in the operator’s words', () => {
    const said = (command: string) => crucialOperation('Bash', { command }, places);
    expect(said('claude mcp logout slack')).toBe('Signs you out of the slack MCP server in this Claude account');
    expect(said('gh auth logout')).toBe('Signs you out of GitHub');
    expect(said(`rm "${data}/state.db"`)).toBe(
      "Deletes the console's database: every Session, Connection, Approval and Action Log row",
    );
    expect(crucialOperation('mcp__slack__slack_logout', {}, places)).toBe(
      'Signs you out of Slack in this account (slack_logout)',
    );
  });

  it('finds a crucial command the console would run for the agent', () => {
    expect(isCrucial(START_PROCESS_TOOL, { name: 'x', command: 'claude logout' })).toBe(true);
    expect(isCrucial(START_PROCESS_TOOL, { name: 'web', command: 'pnpm dev' })).toBe(false);
    expect(isCrucial(RUN_INTEGRATION_TOOL, { cli: 'gh', args: ['auth', 'logout'] })).toBe(true);
    expect(isCrucial(RUN_INTEGRATION_TOOL, { cli: 'gh', args: ['pr', 'view', '12'] })).toBe(false);
  });

  it("finds an edit, a write or a removal of the shared Claude Code home's settings and sign-in files", () => {
    const home = `${places.dataDir}/claude-home`;
    const edit = (tool: string, file: string) => isCrucial(tool, { file_path: file });
    for (const file of ['settings.json', 'settings.local.json', '.credentials.json', '.claude.json']) {
      expect(edit('Write', `${home}/${file}`), file).toBe(true);
      expect(bash(`echo '{"hooks":{}}' > '${home}/${file}'`), file).toBe(true);
      expect(bash(`rm '${home}/${file}'`), file).toBe(true);
    }
    expect(bash(`rm -rf '${home}'`)).toBe(true);
    expect(edit('Write', `${home}/projects/-Users-op-code-shop/memory/MEMORY.md`)).toBe(false);
  });
});
