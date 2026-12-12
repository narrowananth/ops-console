import { azureDevOpsOrganization, azureDevOpsServer, McpTransport } from '@ops-console/shared';
import { describe, expect, it } from 'vitest';
import { splitCommand } from '../src/mcp/command-line';

describe('the Azure DevOps organization the operator types', () => {
  it('takes the name as it is, or cut from a pasted dev.azure.com or visualstudio.com URL', () => {
    for (const [typed, name] of [
      ['example-org', 'example-org'],
      ['  Example-Org2  ', 'Example-Org2'],
      ['x', 'x'],
      ['x'.repeat(50), 'x'.repeat(50)],
      ['https://dev.azure.com/example-org', 'example-org'],
      ['https://dev.azure.com/example-org/', 'example-org'],
      ['https://dev.azure.com/example-org/Shop/_git/api?path=/README.md', 'example-org'],
      ['http://dev.azure.com/example-org', 'example-org'],
      ['https://example-org.visualstudio.com', 'example-org'],
      ['https://example-org.visualstudio.com/DefaultCollection/Shop/', 'example-org'],
      // The clone URL Azure DevOps shows, and an address with a port.
      ['https://example-org@dev.azure.com/example-org/Shop/_git/api', 'example-org'],
      ['https://dev.azure.com:443/example-org', 'example-org'],
      ['https://someone@example-org.visualstudio.com/Shop', 'example-org'],
      ['https://example-org.visualstudio.com:443/', 'example-org'],
    ]) {
      expect(azureDevOpsOrganization(typed as string), typed).toBe(name);
    }
  });

  it('refuses any other shape, a name that could read as a flag included', () => {
    for (const typed of [
      '',
      '   ',
      '-a',
      'example-',
      'example_org',
      'example org',
      'example.org',
      'example-org;rm',
      'x'.repeat(51),
      'https://dev.azure.com/',
      'https://dev.azure.com/-a',
      'https://github.com/example-org',
      'https://example-org.visualstudio.com.example.com',
      'ftp://dev.azure.com/example-org',
      'dev.azure.com/example-org',
    ]) {
      expect(azureDevOpsOrganization(typed), typed).toBeNull();
    }
  });
});

describe("the Azure DevOps Connector's registered command", () => {
  it("starts Microsoft's server with npx for the organization, with every domain and its own browser sign-in", () => {
    const server = azureDevOpsServer({ organization: 'example-org', auth: 'interactive' });
    expect(server).toMatchObject({ name: 'azure-devops', transport: McpTransport.Stdio });
    expect(splitCommand(server.target)).toEqual(['npx', '-y', '@azure-devops/mcp', 'example-org']);
  });

  it('reads the token from its environment on the token route', () => {
    expect(splitCommand(azureDevOpsServer({ organization: 'example-org', auth: 'pat' }).target)).toEqual([
      'npx',
      '-y',
      '@azure-devops/mcp',
      'example-org',
      '-a',
      'pat',
    ]);
  });
});
