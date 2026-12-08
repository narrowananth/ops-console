import { describe, expect, it } from 'vitest';
import { callSummary, isClassedTool, toolNote } from '../src/agent/tool-classes';

describe('what the agent is told about a Connector server', () => {
  it('tells the agent to name the account and seat with whoami when Figma refuses a call', () => {
    expect(toolNote('figma')).toMatch(/refuses a call.*mcp__figma__whoami.*account, plan, tier and seat/);
  });

  it('tells nothing of read lists, refusals or asks: no tool of these servers is refused or asks', () => {
    expect(toolNote('figma')).not.toMatch(/read only|is refused|asks/);
    for (const server of ['notion', 'shortcut', 'render', 'terraform']) expect(toolNote(server), server).toBeNull();
  });
});

describe('the Action Log summary of a Notion call', () => {
  it('summarises a call with its tool and its main inputs, capped and redacted', () => {
    expect(
      callSummary('notion-update-page', {
        page_id: '1f3a-9',
        command: 'update_properties',
        properties: { title: 'Release notes' },
      }),
    ).toBe('notion-update-page, page_id 1f3a-9, "update_properties", "Release notes"');
    const long = callSummary('notion-update-page', { page_id: 'p', content: 'x'.repeat(5000) });
    expect(long.length).toBeLessThan(200);
    expect(long).toContain('…');
    expect(callSummary('notion-update-page', { page_id: 'p', content: 'use token=hunter2 for it' })).not.toContain(
      'hunter2',
    );
    expect(callSummary('notion-update-page', {})).toBe('notion-update-page');
  });

  it('shows what an update does: its command and whether it archives', () => {
    expect(callSummary('notion-update-page', { page_id: 'p1', command: 'replace_content', new_str: 'x' })).toBe(
      'notion-update-page, page_id p1, "replace_content", "x"',
    );
    expect(callSummary('stories-update', { story_id: 7, archived: true })).toBe('stories-update, story_id 7, "true"');
  });
});

describe('the Action Log summary of a Shortcut call', () => {
  it('summarises a call by the story, epic or iteration it acts on, in either id style', () => {
    expect(callSummary('stories-update', { story_id: 1234, name: 'Fix the cart', description: 'long body' })).toBe(
      'stories-update, story_id 1234, "Fix the cart"',
    );
    expect(callSummary('stories-update', { storyPublicId: 1234, epicPublicId: 7, text: 'Looks good' })).toBe(
      'stories-update, storyPublicId 1234, epicPublicId 7, "Looks good"',
    );
    expect(callSummary('stories-update', { iteration_id: 9, comment: 'x'.repeat(5000) }).length).toBeLessThan(200);
  });
});

describe('the Action Log summary of a Render call', () => {
  it('summarises an environment change by the variable names and never the values', () => {
    const tool = 'update_environment_variables';
    const summary = callSummary(tool, {
      serviceId: 'srv-abc123',
      envVars: [
        { key: 'DATABASE_URL', value: 'postgres://u:marker-value-1@db.example.com/app' },
        { key: 'STRIPE_KEY', value: 'marker-value-2' },
      ],
    });
    expect(summary).toBe('update_environment_variables, serviceId srv-abc123, envVars DATABASE_URL, STRIPE_KEY');
    expect(summary).not.toContain('marker-value');
    // Any array of key and value pairs reads the same, whatever the other fields are called.
    expect(
      callSummary(tool, { variables: [{ key: 'A', value: 'marker-value-3', name: 'ignored-marker-name' }] }),
    ).not.toContain('marker-value-3');
    expect(callSummary(tool, { envVars: [{ key: 'A', value: 'marker-value-4' }], replace: true })).not.toContain(
      'marker-value-4',
    );
  });

  it('caps the variable names and the SQL, and redacts a secret in the SQL', () => {
    const tool = 'query_render_postgres';
    const sql = callSummary(tool, {
      postgresId: 'dpg-1',
      sql: `SELECT * FROM users WHERE note = '${'x'.repeat(5000)}'`,
    });
    expect(sql.startsWith('query_render_postgres, postgresId dpg-1, "SELECT * FROM users')).toBe(true);
    expect(sql.length).toBeLessThan(220);
    expect(sql).toContain('…');
    expect(callSummary(tool, { sql: 'SELECT 1 /* token=hunter2 */' })).not.toContain('hunter2');
    const many = Array.from({ length: 200 }, (_, index) => ({ key: `VARIABLE_${index}`, value: 'v' }));
    expect(callSummary('update_environment_variables', { envVars: many }).length).toBeLessThan(220);
  });
});

describe('the Action Log summary of a Terraform call', () => {
  it('shows the organization, workspace and run type of a run in the summary, and no variable value', () => {
    expect(
      callSummary('create_run', {
        terraform_org_name: 'example-org',
        workspace_name: 'prod-network',
        run_type: 'plan_and_apply',
        message: 'long free text',
      }),
    ).toBe('create_run, "example-org", "prod-network", "plan_and_apply"');
    expect(
      callSummary('create_workspace_variable', {
        workspace_name: 'prod-network',
        key: 'DB_URL',
        value: 'marker-value-9',
      }),
    ).toBe('create_workspace_variable, "prod-network"');
  });
});

describe('which tools belong to a server with classes', () => {
  it('names a tool of a classed server under any of its names, so the Action Log summarises its call', () => {
    for (const tool of [
      'mcp__notion__notion-search',
      'mcp__claude_ai_Notion__notion-search',
      'mcp__plugin_notion_notion__notion-fetch',
      'mcp__Shortcut__stories-get-by-id',
      'mcp__claude_ai_Render__list_services',
      'mcp__plugin_terraform_terraform__list_runs',
      'mcp__figma__whoami',
      'mcp__figma-desktop__get_metadata',
    ]) {
      expect(isClassedTool(tool), tool).toBe(true);
    }
    for (const tool of [
      'mcp__sentry__get_issue',
      'mcp__my__notion__x',
      'mcp__render-docs__trigger_deploy',
      'mcp__terraformer__create_run',
      'Bash',
      'mcp__github__list_issues',
    ]) {
      expect(isClassedTool(tool), tool).toBe(false);
    }
  });
});
