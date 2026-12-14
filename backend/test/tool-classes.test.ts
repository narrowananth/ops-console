import { describe, expect, it } from 'vitest';
import { callSummary, isClassedTool, toolNote } from '../src/agent/tool-classes';

describe('what the agent is told about a Connector server', () => {
  it('tells the agent to name the account and seat with whoami when Figma refuses a call', () => {
    expect(toolNote('figma')).toMatch(/refuses a call.*mcp__figma__whoami.*account, plan, tier and seat/);
  });

  it('tells nothing of read lists, refusals or asks: no tool of these servers is refused or asks', () => {
    expect(toolNote('figma')).not.toMatch(/read only|is refused|asks/);
    for (const server of ['notion', 'shortcut', 'render', 'terraform', 'vercel', 'stripe', 'cloudflare']) {
      expect(toolNote(server), server).toBeNull();
    }
  });
});

describe('the Action Log summary of a Notion call', () => {
  it('summarises a call with its tool and its main inputs, capped and redacted', () => {
    expect(
      callSummary('notion', 'notion-update-page', {
        page_id: '1f3a-9',
        command: 'update_properties',
        properties: { title: 'Release notes' },
      }),
    ).toBe('notion-update-page, page_id 1f3a-9, "update_properties", "Release notes"');
    const long = callSummary('notion', 'notion-update-page', { page_id: 'p', content: 'x'.repeat(5000) });
    expect(long.length).toBeLessThan(200);
    expect(long).toContain('…');
    expect(
      callSummary('notion', 'notion-update-page', { page_id: 'p', content: 'use token=hunter2 for it' }),
    ).not.toContain('hunter2');
    expect(callSummary('notion', 'notion-update-page', {})).toBe('notion-update-page');
  });

  it('shows what an update does: its command and whether it archives', () => {
    expect(
      callSummary('notion', 'notion-update-page', { page_id: 'p1', command: 'replace_content', new_str: 'x' }),
    ).toBe('notion-update-page, page_id p1, "replace_content", "x"');
    expect(callSummary('shortcut', 'stories-update', { story_id: 7, archived: true })).toBe(
      'stories-update, story_id 7, "true"',
    );
  });
});

describe('the Action Log summary of a Shortcut call', () => {
  it('summarises a call by the story, epic or iteration it acts on, in either id style', () => {
    expect(
      callSummary('shortcut', 'stories-update', { story_id: 1234, name: 'Fix the cart', description: 'long body' }),
    ).toBe('stories-update, story_id 1234, "Fix the cart"');
    expect(
      callSummary('shortcut', 'stories-update', { storyPublicId: 1234, epicPublicId: 7, text: 'Looks good' }),
    ).toBe('stories-update, storyPublicId 1234, epicPublicId 7, "Looks good"');
    expect(
      callSummary('shortcut', 'stories-update', { iteration_id: 9, comment: 'x'.repeat(5000) }).length,
    ).toBeLessThan(200);
  });
});

describe('the Action Log summary of a Render call', () => {
  it('summarises an environment change by the variable names and never the values', () => {
    const tool = 'update_environment_variables';
    const summary = callSummary('render', tool, {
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
      callSummary('render', tool, { variables: [{ key: 'A', value: 'marker-value-3', name: 'ignored-marker-name' }] }),
    ).not.toContain('marker-value-3');
    expect(
      callSummary('render', tool, { envVars: [{ key: 'A', value: 'marker-value-4' }], replace: true }),
    ).not.toContain('marker-value-4');
  });

  it('caps the variable names and the SQL, and redacts a secret in the SQL', () => {
    const tool = 'query_render_postgres';
    const sql = callSummary('render', tool, {
      postgresId: 'dpg-1',
      sql: `SELECT * FROM users WHERE note = '${'x'.repeat(5000)}'`,
    });
    expect(sql.startsWith('query_render_postgres, postgresId dpg-1, "SELECT * FROM users')).toBe(true);
    expect(sql.length).toBeLessThan(220);
    expect(sql).toContain('…');
    expect(callSummary('render', tool, { sql: 'SELECT 1 /* token=hunter2 */' })).not.toContain('hunter2');
    const many = Array.from({ length: 200 }, (_, index) => ({ key: `VARIABLE_${index}`, value: 'v' }));
    expect(callSummary('render', 'update_environment_variables', { envVars: many }).length).toBeLessThan(220);
  });
});

describe('the Action Log summary of a Terraform call', () => {
  it('shows the organization, workspace and run type of a run in the summary, and no variable value', () => {
    expect(
      callSummary('terraform', 'create_run', {
        terraform_org_name: 'example-org',
        workspace_name: 'prod-network',
        run_type: 'plan_and_apply',
        message: 'long free text',
      }),
    ).toBe('create_run, "example-org", "prod-network", "plan_and_apply"');
    expect(
      callSummary('terraform', 'create_workspace_variable', {
        workspace_name: 'prod-network',
        key: 'DB_URL',
        value: 'marker-value-9',
      }),
    ).toBe('create_workspace_variable, "prod-network"');
  });
});

describe('the Action Log summary of a Stripe call', () => {
  it('shows the method and path of a write and never its body, under any of the server names', () => {
    const write = {
      method: 'POST',
      path: '/v1/customers/cus_123',
      params: { email: 'someone@example.com', name: 'Customer Name', description: 'card 4242' },
    };
    for (const server of ['stripe', 'claude_ai_Stripe', 'plugin_stripe_stripe']) {
      expect(callSummary(server, 'stripe_api_write', write), server).toBe(
        'stripe_api_write, "POST", "/v1/customers/cus_123"',
      );
    }
    expect(callSummary('stripe', 'stripe_api_write', { body: { name: 'x' } })).toBe('stripe_api_write');
  });

  it('shows no name, email or text of any other Stripe tool, whose writes Stripe does not list', () => {
    expect(callSummary('stripe', 'setup_recipient', { name: 'Customer Name', email: 'someone@example.com' })).toBe(
      'setup_recipient',
    );
    expect(callSummary('stripe', 'stripe_api_read', { path: '/v1/charges/ch_1' })).toBe(
      'stripe_api_read, "/v1/charges/ch_1"',
    );
  });
});

describe('the Action Log summary of a Cloudflare call', () => {
  it('shows the code of an execute capped at 120 characters and redacted, and the account', () => {
    const code = `async () => cloudflare.request({ path: '/zones' }) // ${'x'.repeat(300)}`;
    const summary = callSummary('cloudflare', 'execute', { code, account_id: 'acc-9' });
    expect(summary).toBe(`execute, "${code.slice(0, 120)}…", account_id acc-9`);
    expect(
      callSummary('claude_ai_Cloudflare_Developer_Platform', 'execute', { code: 'use token=hunter2 here' }),
    ).not.toContain('hunter2');
  });

  it("leaves out the code of another server's execute", () => {
    expect(callSummary('notion', 'execute', { code: 'rm -rf /' })).toBe('execute');
  });
});

describe('the Action Log summary of a Jenkins call', () => {
  const MARKER = 'marker-value-5e2a';

  it('shows the job, the build and the names of build parameters, never their values', () => {
    expect(
      callSummary('jenkins', 'triggerBuild', {
        jobFullName: 'shop/deploy',
        parameters: { DEPLOY_ENV: 'prod', DB_PASSWORD: MARKER },
      }),
    ).toBe('triggerBuild, "shop/deploy", parameters DEPLOY_ENV, DB_PASSWORD');
    expect(callSummary('jenkins', 'cancelBuild', { jobFullName: 'shop/deploy', buildNumber: 42 })).toBe(
      'cancelBuild, "shop/deploy", "42"',
    );
    expect(
      callSummary('jenkins', 'updateBuild', { jobFullName: 'shop/deploy', buildNumber: 42, description: MARKER }),
    ).toBe('updateBuild, "shop/deploy", "42"');
    expect(callSummary('jenkins', 'whoAmI', {})).toBe('whoAmI');
  });

  it('shows the pattern of a log search and the SCM URL of a job search, capped and redacted', () => {
    expect(
      callSummary('jenkins', 'searchBuildLog', { jobFullName: 'shop/api', buildNumber: 7, pattern: 'ERROR.*timeout' }),
    ).toBe('searchBuildLog, "shop/api", "7", "ERROR.*timeout"');
    expect(callSummary('jenkins', 'findJobsWithScmUrl', { scmUrl: 'git@example.com:shop/api.git' })).toBe(
      'findJobsWithScmUrl, "git@example.com:shop/api.git"',
    );
    const long = callSummary('jenkins', 'searchBuildLog', { jobFullName: 'shop/api', pattern: 'x'.repeat(5000) });
    expect(long.length).toBeLessThan(200);
    expect(long).toContain('…');
    expect(callSummary('jenkins', 'searchBuildLog', { pattern: 'token=hunter2' })).not.toContain('hunter2');
  });

  it('shows the job of a new pipeline and of a replay, never the script', () => {
    expect(
      callSummary('jenkins', 'createPipeline', { jobName: 'shop/release', pipelineScript: `pipeline { ${MARKER} }` }),
    ).toBe('createPipeline, "shop/release"');
    expect(
      callSummary('jenkins', 'replayBuild', {
        jobFullName: 'shop/deploy',
        buildNumber: 9,
        mainScript: `node { sh 'echo ${MARKER}' }`,
        loadedScripts: { lib: MARKER },
      }),
    ).toBe('replayBuild, "shop/deploy", "9"');
  });

  it("logs a call to the plugin's server under another name the same way, in any case", () => {
    const call = { jobName: 'shop/release', pipelineScript: MARKER };
    for (const server of [
      'jenkins',
      'Jenkins',
      'jenkins-prod',
      'my_jenkins',
      'claude_ai_Jenkins',
      'plugin_jenkins_jenkins',
    ]) {
      expect(callSummary(server, 'createPipeline', call), server).toBe('createPipeline, "shop/release"');
      expect(isClassedTool(`mcp__${server}__createPipeline`), server).toBe(true);
    }
    expect(isClassedTool('mcp__myjenkinsish__createPipeline')).toBe(false);
    expect(toolNote('jenkins')).toBeNull();
  });
});

describe('the Action Log summary of an AWS call', () => {
  const MARKER = 'marker-value-8c1f';

  it('shows the first 120 characters of a script, redacted, and the profile, and nothing else of the call', () => {
    const script = `import boto3\ns3 = boto3.client('s3')\nprint(s3.list_buckets())\n# ${'x'.repeat(200)}`;
    const summary = callSummary('aws', 'aws___run_script', {
      script,
      aws_profile: 'shop-ro',
      variables: { DB_PASSWORD: MARKER },
    });
    expect(summary).toBe(`aws___run_script, "${script.slice(0, 120)}…", "shop-ro"`);
    expect(summary).not.toContain(MARKER);
    expect(callSummary('aws', 'aws___run_script', { script: "token='hunter2'\nprint(1)" })).not.toContain('hunter2');
    expect(callSummary('aws', 'aws___run_script', { script: 'print(1)' })).toBe('aws___run_script, "print(1)"');
  });

  it('shows the bucket, key and method of a presigned URL, the id of a task, and the query or page of the docs', () => {
    expect(
      callSummary('aws', 'aws___get_presigned_url', {
        bucket: 'shop-exports',
        key: 'orders/2026-12.csv',
        method: 'GET',
        expires_in: 900,
      }),
    ).toBe('aws___get_presigned_url, "shop-exports", "orders/2026-12.csv", "GET"');
    expect(callSummary('aws', 'aws___get_tasks', { task_id: 'tsk-41f2' })).toBe('aws___get_tasks, task_id tsk-41f2');
    expect(callSummary('aws', 'aws___search_documentation', { search_phrase: 'S3 lifecycle rules', limit: 5 })).toBe(
      'aws___search_documentation, "S3 lifecycle rules"',
    );
    expect(
      callSummary('aws', 'aws___read_documentation', {
        url: 'https://docs.aws.amazon.com/AmazonS3/latest/userguide/lifecycle.html',
        max_length: 5000,
      }),
    ).toBe('aws___read_documentation, "https://docs.aws.amazon.com/AmazonS3/latest/userguide/lifecycle.html"');
    expect(callSummary('aws', 'aws___list_regions', {})).toBe('aws___list_regions');
  });

  it("logs a call to AWS's server under another name the same way, in any case, and leaves CloudWatch's alone", () => {
    const call = { script: 'print(1)', aws_profile: 'ops', secret: MARKER };
    for (const server of [
      'aws',
      'AWS',
      'aws-mcp',
      'AWS_MCP',
      'claude_ai_AWS',
      'plugin_aws_aws-mcp',
      'plugin_aws-core_aws-mcp',
      'plugin_deploy-on-aws_aws-mcp',
    ]) {
      expect(callSummary(server, 'aws___run_script', call), server).toBe('aws___run_script, "print(1)", "ops"');
      expect(isClassedTool(`mcp__${server}__aws___run_script`), server).toBe(true);
    }
    for (const server of ['cloudwatch', 'aws-cloudwatch', 'awslabs', 'my-aws-tools']) {
      expect(isClassedTool(`mcp__${server}__aws___run_script`), server).toBe(false);
    }
    expect(toolNote('aws')).toBeNull();
  });
});

describe('the Action Log summary of an Azure DevOps call', () => {
  const MARKER = 'marker-value-3a9e';

  it('shows the project, the repository, the pull request, its title and branches, never its description', () => {
    expect(
      callSummary('azure-devops', 'repo_create_pull_request', {
        project: 'Shop',
        repositoryId: 'shop-api',
        sourceRefName: 'refs/heads/fix/checkout',
        targetRefName: 'refs/heads/main',
        title: 'Fix checkout totals',
        description: MARKER,
      }),
    ).toBe(
      'repo_create_pull_request, "Shop", repositoryId shop-api, "Fix checkout totals", "refs/heads/fix/checkout", "refs/heads/main"',
    );
    expect(
      callSummary('azure-devops', 'repo_reply_to_comment', {
        repositoryId: 'shop-api',
        pullRequestId: 118,
        threadId: 4,
        content: MARKER,
      }),
    ).toBe('repo_reply_to_comment, repositoryId shop-api, pullRequestId 118');
  });

  it('shows a work item, a pipeline, a build, a wiki page and a test plan by id, never a comment, page or variable value', () => {
    expect(callSummary('azure-devops', 'wit_get_work_item', { id: 4821, project: 'Shop', expand: 'all' })).toBe(
      'wit_get_work_item, "Shop", id 4821',
    );
    expect(
      callSummary('azure-devops', 'wit_add_work_item_comment', { project: 'Shop', workItemId: 4821, comment: MARKER }),
    ).toBe('wit_add_work_item_comment, "Shop", workItemId 4821');
    expect(
      callSummary('azure-devops', 'pipelines_run_pipeline', {
        project: 'Shop',
        pipelineId: 12,
        variables: { DB_PASSWORD: { value: MARKER, isSecret: true } },
      }),
    ).toBe('pipelines_run_pipeline, "Shop", pipelineId 12');
    expect(callSummary('azure-devops', 'pipelines_get_build_log', { project: 'Shop', buildId: 9031 })).toBe(
      'pipelines_get_build_log, "Shop", buildId 9031',
    );
    expect(
      callSummary('azure-devops', 'wiki_create_or_update_page', {
        wikiIdentifier: 'Shop.wiki',
        project: 'Shop',
        path: '/Runbooks/Deploy',
        content: MARKER,
      }),
    ).toBe('wiki_create_or_update_page, "Shop", "Shop.wiki", "/Runbooks/Deploy"');
    expect(callSummary('azure-devops', 'testplan_list_test_cases', { project: 'Shop', planId: 7, suiteId: 3 })).toBe(
      'testplan_list_test_cases, "Shop", planId 7',
    );
    expect(callSummary('azure-devops', 'core_list_projects', {})).toBe('core_list_projects');
  });

  it("shows a query's text, capped and redacted", () => {
    expect(callSummary('azure-devops', 'search_code', { searchText: 'CheckoutTotals', top: 10 })).toBe(
      'search_code, "CheckoutTotals"',
    );
    const long = callSummary('azure-devops', 'search_workitem', { searchText: 'x'.repeat(5000) });
    expect(long.length).toBeLessThan(200);
    expect(long).toContain('…');
    expect(callSummary('azure-devops', 'search_code', { searchText: 'token=hunter2' })).not.toContain('hunter2');
  });

  it("logs a call to Microsoft's server under another name the same way, in any case", () => {
    const call = { project: 'Shop', workItemId: 7, comment: MARKER };
    for (const server of [
      'azure-devops',
      'Azure-DevOps',
      'azure_devops',
      'azuredevops',
      'ado',
      'ADO',
      'ado-prod',
      'claude_ai_Azure_DevOps',
      'plugin_azure-devops_ado',
    ]) {
      expect(callSummary(server, 'wit_add_work_item_comment', call), server).toBe(
        'wit_add_work_item_comment, "Shop", workItemId 7',
      );
      expect(isClassedTool(`mcp__${server}__wit_add_work_item_comment`), server).toBe(true);
    }
    for (const server of ['adobe', 'shadow', 'azure', 'azure-mcp', 'prod_ado', 'my-ado-tools', 'shadow-ado']) {
      expect(isClassedTool(`mcp__${server}__wit_add_work_item_comment`), server).toBe(false);
    }
    expect(toolNote('azure-devops')).toBeNull();
  });
});

describe('the Action Log summary of an Outlook or Teams call', () => {
  const MARKER = 'marker-value-7c2d';
  const mail = {
    body: {
      Message: {
        subject: 'Checkout outage update',
        body: { contentType: 'Text', content: MARKER },
        toRecipients: [{ emailAddress: { address: 'ops@example.com', name: 'Ops' } }],
        ccRecipients: [{ emailAddress: { address: 'lead@example.com' } }],
        attachments: [{ name: 'notes.txt', contentBytes: MARKER }],
      },
      SaveToSentItems: true,
    },
  };

  it("shows a mail's subject and recipients, never its body or attachment", () => {
    expect(callSummary('outlook', 'send-mail', mail)).toBe(
      'send-mail, "Checkout outage update", to ops@example.com, lead@example.com',
    );
    expect(callSummary('outlook', 'reply-mail-message', { messageId: 'AAMkAD12', body: { comment: MARKER } })).toBe(
      'reply-mail-message, messageId AAMkAD12',
    );
    expect(
      callSummary('outlook', 'list-shared-mailbox-folder-messages', {
        userId: 'support@example.com',
        mailFolderId: 'inbox',
        $top: 10,
      }),
    ).toBe('list-shared-mailbox-folder-messages, userId support@example.com, mailFolderId inbox');
  });

  it('shows the team, channel or chat of a Teams message, never its text', () => {
    expect(
      callSummary('teams', 'send-channel-message', {
        teamId: 'team-7',
        channelId: '19:abc@thread.tacv2',
        body: { body: { content: MARKER } },
      }),
    ).toBe('send-channel-message, teamId team-7, channelId 19:abc@thread.tacv2');
    expect(
      callSummary('teams', 'send-chat-message', { chatId: '19:chat-1', body: { body: { content: MARKER } } }),
    ).toBe('send-chat-message, chatId 19:chat-1');
  });

  it("shows an event's subject and attendees, a drive item and a site by id, never a file's content", () => {
    expect(
      callSummary('outlook', 'create-calendar-event', {
        body: {
          subject: 'Incident review',
          body: { content: MARKER },
          attendees: [{ emailAddress: { address: 'ops@example.com' }, type: 'required' }],
        },
      }),
    ).toBe('create-calendar-event, "Incident review", to ops@example.com');
    expect(
      callSummary('outlook', 'upload-file-content', { driveId: 'b!drive', driveItemId: '01ITEM', body: MARKER }),
    ).toBe('upload-file-content, driveId b!drive, driveItemId 01ITEM');
    expect(callSummary('outlook', 'list-sharepoint-site-items', { siteId: 'example.sharepoint.com,1,2' })).toBe(
      'list-sharepoint-site-items, siteId example.sharepoint.com,1,2',
    );
    expect(callSummary('outlook', 'get-my-profile', {})).toBe('get-my-profile');
    // As many pieces as any other summary shows, however many the call names.
    expect(
      callSummary('outlook', 'move-mail-message', {
        userId: 'support@example.com',
        mailFolderId: 'inbox',
        messageId: 'AAMkAD12',
        teamId: 'team-7',
        channelId: '19:ops',
        chatId: '19:chat-1',
        driveId: 'b!drive',
      }).split(', '),
    ).toHaveLength(6);
  });

  it("shows a search's text, capped and redacted", () => {
    expect(callSummary('outlook', 'list-mail-messages', { $search: '"checkout timeout"', $top: 5 })).toBe(
      'list-mail-messages, ""checkout timeout""',
    );
    expect(
      callSummary('outlook', 'search-query', {
        body: { requests: [{ entityTypes: ['driveItem'], query: { queryString: 'runbook deploy' } }] },
      }),
    ).toBe('search-query, "runbook deploy"');
    expect(callSummary('outlook', 'search-files', { queryString: 'runbook deploy' })).toBe(
      'search-files, "runbook deploy"',
    );
    expect(callSummary('outlook', 'search-onedrive-files', { driveId: 'b!drive', q: 'quarterly report' })).toBe(
      'search-onedrive-files, driveId b!drive, "quarterly report"',
    );
    const long = callSummary('outlook', 'search-files', { queryString: 'x'.repeat(5000) });
    expect(long.length).toBeLessThan(200);
    expect(long).toContain('…');
    expect(callSummary('outlook', 'list-mail-messages', { $search: 'password=hunter2' })).not.toContain('hunter2');
  });

  it("logs a call to Softeria's server under another name the same way, in any case", () => {
    for (const server of [
      'ms365',
      'MS365',
      'ms-365',
      'ms_365',
      'ms365-work',
      'ms-365-mcp-server',
      'microsoft365',
      'Microsoft-365',
      'softeria-ms-365',
      'plugin_ms365_ms365',
    ]) {
      expect(callSummary(server, 'send-mail', mail), server).toBe(
        'send-mail, "Checkout outage update", to ops@example.com, lead@example.com',
      );
      expect(isClassedTool(`mcp__${server}__send-mail`), server).toBe(true);
    }
    for (const server of ['claude_ai_Microsoft_365', 'ms3650', 'my-ms365', 'outlooker', 'my-teams']) {
      expect(isClassedTool(`mcp__${server}__send-mail`), server).toBe(false);
    }
    expect(toolNote('ms365')).toBeNull();
  });

  it('logs Outlook and Teams under their own names, and under the names they may be added with by hand', () => {
    for (const server of ['outlook', 'Outlook', 'outlook-mcp', 'softeria-outlook', 'plugin_ms365_outlook']) {
      expect(callSummary(server, 'send-mail', mail), server).toBe(
        'send-mail, "Checkout outage update", to ops@example.com, lead@example.com',
      );
    }
    for (const server of ['teams', 'Teams', 'ms-teams', 'microsoft-teams', 'teams-mcp', 'plugin_ms365_teams']) {
      expect(callSummary(server, 'send-chat-message', { chatId: '19:chat-1', body: MARKER }), server).toBe(
        'send-chat-message, chatId 19:chat-1',
      );
    }
    expect(toolNote('outlook')).toBeNull();
    expect(toolNote('teams')).toBeNull();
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
      'mcp__vercel__list_deployments',
      'mcp__claude_ai_Vercel__list_projects',
      'mcp__plugin_vercel_vercel__get_deployment',
      'mcp__stripe__stripe_api_write',
      'mcp__claude_ai_Stripe__stripe_api_read',
      'mcp__plugin_stripe_stripe__stripe_api_search',
      'mcp__cloudflare__execute',
      'mcp__claude_ai_Cloudflare__search',
      'mcp__plugin_cloudflare_cloudflare__execute',
      'mcp__claude_ai_Cloudflare_Developer_Platform__execute',
      'mcp__claude_ai_Stripe_Payments__stripe_api_read',
    ]) {
      expect(isClassedTool(tool), tool).toBe(true);
    }
    for (const tool of [
      'mcp__sentry__get_issue',
      'mcp__my__notion__x',
      'mcp__render-docs__trigger_deploy',
      'mcp__terraformer__create_run',
      'mcp__stripe-docs__search',
      'mcp__my_cloudflare__execute',
      'mcp__vercel2__list_projects',
      'Bash',
      'mcp__github__list_issues',
    ]) {
      expect(isClassedTool(tool), tool).toBe(false);
    }
  });
});
