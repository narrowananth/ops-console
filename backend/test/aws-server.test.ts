import { AWS_MCP_REGIONS, awsServer, McpTransport } from '@ops-console/shared';
import { describe, expect, it } from 'vitest';
import { splitCommand } from '../src/mcp/command-line';

describe("the AWS Connector's registered command", () => {
  const config = { profile: 'shop-ro', server_region: 'eu-central-1', region: 'eu-north-1', allow_writes: false };

  it("starts AWS's proxy with uvx at the server region's address, signing with the profile, acting in the default region, read-only", () => {
    const server = awsServer(config);
    expect(server).toMatchObject({ name: 'aws', transport: McpTransport.Stdio });
    expect(splitCommand(server.target)).toEqual([
      'uvx',
      'mcp-proxy-for-aws-cli@latest',
      'https://aws-mcp.eu-central-1.api.aws/mcp',
      '--profile',
      'shop-ro',
      '--metadata',
      'AWS_REGION=eu-north-1',
      '--read-only',
    ]);
  });

  it('leaves out --read-only once Sessions may change AWS', () => {
    expect(splitCommand(awsServer({ ...config, allow_writes: true }).target)).not.toContain('--read-only');
  });

  it('has an address in each of the eight server regions', () => {
    expect([...AWS_MCP_REGIONS].sort()).toEqual(
      [
        'us-east-1',
        'us-west-2',
        'ap-southeast-1',
        'ap-southeast-2',
        'ap-northeast-1',
        'eu-central-1',
        'eu-west-1',
        'eu-west-2',
      ].sort(),
    );
    for (const region of AWS_MCP_REGIONS) {
      expect(splitCommand(awsServer({ ...config, server_region: region }).target)[2]).toBe(
        `https://aws-mcp.${region}.api.aws/mcp`,
      );
    }
  });
});
