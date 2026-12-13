import { CONNECTOR_NAMES, ConnectorId, type LogSource } from '@ops-console/shared';
import { NEW_RELIC_QUERY_TOOL } from '../agent/new-relic-tool';
import { RUN_INTEGRATION_TOOL } from '../agent/pull-request-tool';
import type { LogRoute } from './log-source-config';

/**
 * What the agent is told about the Alert's log source. A Datadog Alert has the pup CLI, run in the daemon through the
 * console's integration tool, and the datadog-pup MCP Server. The Log folder has no tool, and the agent never reads it.
 * A CloudWatch Alert has the AWS Connector's MCP Server when it is connected, and the `aws` CLI in the run's shell
 * with the CloudWatch logs Connector's profile and region either way. A Loki Alert has the Grafana MCP Server, and a New
 * Relic Alert the New Relic one, each registered with Claude Code when the Connector connected. A Loki read at an
 * address, its own or through a Grafana, has no tool, like the Log folder. A New Relic Alert read with a User API key
 * has the console's own NRQL tool instead, since the key stays in the daemon.
 */
export function logSourceRule(connector: LogSource, route: LogRoute = null): string {
  const name = CONNECTOR_NAMES[connector];
  if (connector === ConnectorId.Datadog) {
    return `Log source: ${name}, read by the console with the operator's Datadog sign-in. When you need more logs than the lines here, search them with the pup CLI through the ${RUN_INTEGRATION_TOOL} tool (cli pup, args logs, search, --query, then the Datadog query above, narrowed as you need), or with the tools of the datadog-pup MCP Server (mcp__datadog-pup__*). Read only.`;
  }
  if (connector === ConnectorId.OtelLogs) {
    return `Log source: ${name}, read by the console from a folder on the operator's Mac that you cannot read. Use no \`pup\` and no Datadog MCP Server for this Alert. You have no log tool: work from the log lines here, and say in the Report when you needed more logs than they give.`;
  }
  if (connector === ConnectorId.CloudWatchLogs) {
    const aws =
      route !== null && typeof route === 'object' ? ` --profile ${route.profile} --region ${route.region}` : '';
    // The AWS server signs with the AWS Connector's profile; the log group lives in this Connector's account and region.
    const where =
      route !== null && typeof route === 'object' ? `, in profile ${route.profile} and region ${route.region}` : '';
    return `Log source: ${name}, a log group the console reads with the AWS CLI. Use no \`pup\` and no Datadog MCP Server for this Alert. When you need more logs than the lines here, run a Logs Insights query on the log group in the filter${where}: with the AWS MCP Server's tools (mcp__aws__*) when you have them, passing that profile and region rather than the AWS Connector's own, or else in your shell with \`aws logs start-query${aws}\`, then \`aws logs get-query-results\`. Read only.`;
  }
  if (connector === ConnectorId.LokiLogs && (route === 'direct' || route === 'grafana_url')) {
    return `Log source: ${name}, a Loki that the console reads at an address on the operator's network (its own or through a self-hosted Grafana), which you cannot reach. Use no \`pup\` and no Datadog MCP Server for this Alert. You have no log tool: work from the log lines here and the filter, and say in the Report when you needed more logs than they give.`;
  }
  if (connector === ConnectorId.LokiLogs) {
    return `Log source: ${name}, a Loki data source in Grafana Cloud that the console reads through Grafana's hosted server. Use no \`pup\` and no Datadog MCP Server for this Alert. When you need more logs than the lines here, use the Grafana MCP Server's Loki tools: query logs with LogQL, list label names and values. Query the service and env in the filter, with the labels service_name and deployment_environment_name. Read only.`;
  }
  if (connector === ConnectorId.NewRelicLogs && route === 'key') {
    return `Log source: ${name}, an account the console reads through New Relic's API with the operator's key, which you never see. Use no \`pup\` and no Datadog MCP Server for this Alert. When you need more logs than the lines here, call the ${NEW_RELIC_QUERY_TOOL} tool with NRQL text only: it runs one read-only query for the account and returns at most 200 rows. Query the Log event type with the service.name and environment attributes in the filter, and give the query its own SINCE and LIMIT. You have no other New Relic tool.`;
  }
  return `Log source: ${name}, an account the console reads through New Relic's hosted server. Use no \`pup\` and no Datadog MCP Server for this Alert. When you need more logs than the lines here, use the New Relic MCP Server's NRQL query tool. Query the Log event type with the service.name and environment attributes in the filter. Read only.`;
}

/** The Alert's stored query as the brief names it: Datadog's query string, or the other sources' filter. */
export const queryLabel = (connector: LogSource): string =>
  connector === ConnectorId.Datadog ? 'Datadog query' : `${CONNECTOR_NAMES[connector]} filter`;
