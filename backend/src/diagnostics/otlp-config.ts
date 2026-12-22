import { OtlpSignal, OtlpSource } from '@ops-console/shared';
import { z } from 'zod';

/** Where a signal's spans or log lines go: the URL, the headers that go with it, and what set it. */
export type OtlpEndpoint = {
  url: string;
  headers: Record<string, string>;
  source: OtlpSource.Environment | OtlpSource.Settings;
  variable: string | null;
};

const optional = z
  .string()
  .optional()
  .transform((value) => (value === undefined || value.trim() === '' ? undefined : value.trim()));

const otlpEnvSchema = z.object({
  OPS_CONSOLE_OTLP_TRACES_URL: optional,
  OPS_CONSOLE_OTLP_LOGS_URL: optional,
  OPS_CONSOLE_OTLP_METRICS_URL: optional,
  OPS_CONSOLE_OTLP_HEADERS: optional,
  OTEL_SDK_DISABLED: optional,
  OTEL_EXPORTER_OTLP_ENDPOINT: optional,
  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: optional,
  OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: optional,
  OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: optional,
  OTEL_EXPORTER_OTLP_HEADERS: optional,
  OTEL_EXPORTER_OTLP_TRACES_HEADERS: optional,
  OTEL_EXPORTER_OTLP_LOGS_HEADERS: optional,
  OTEL_EXPORTER_OTLP_METRICS_HEADERS: optional,
});

/** The OTLP variables the daemon started with, parsed once. */
export type OtlpEnvironment = z.infer<typeof otlpEnvSchema>;

export const OTLP_ENVIRONMENT = Symbol('OTLP_ENVIRONMENT');

export function otlpEnvironment(env: NodeJS.ProcessEnv): OtlpEnvironment {
  return otlpEnvSchema.parse(env);
}

/** `k1=v1,k2=v2`, values percent-encoded, as OpenTelemetry writes headers in a variable. */
export function parseHeaders(text: string | undefined): Record<string, string> {
  if (text === undefined) return {};
  const headers: Record<string, string> = {};
  for (const pair of text.split(',')) {
    const at = pair.indexOf('=');
    if (at <= 0) continue;
    const name = pair.slice(0, at).trim();
    const value = pair.slice(at + 1).trim();
    try {
      headers[name] = decodeURIComponent(value);
    } catch {
      headers[name] = value;
    }
  }
  return headers;
}

const SIGNAL_NAME: Record<OtlpSignal, 'TRACES' | 'LOGS' | 'METRICS'> = {
  [OtlpSignal.Traces]: 'TRACES',
  [OtlpSignal.Logs]: 'LOGS',
  [OtlpSignal.Metrics]: 'METRICS',
};

/**
 * A signal's endpoint, in t3code's order: `OPS_CONSOLE_OTLP_<SIGNAL>_URL` with `OPS_CONSOLE_OTLP_HEADERS`; then
 * `OTEL_EXPORTER_OTLP_<SIGNAL>_ENDPOINT`, then `OTEL_EXPORTER_OTLP_ENDPOINT` plus `/v1/<signal>`, each with the OTEL
 * headers; then the saved URL, with no headers. `OTEL_SDK_DISABLED=true` turns every signal off.
 */
export function resolveEndpoint(env: OtlpEnvironment, signal: OtlpSignal, saved: string | null): OtlpEndpoint | null {
  if (env.OTEL_SDK_DISABLED?.toLowerCase() === 'true') return null;
  const name = SIGNAL_NAME[signal];
  const own = env[`OPS_CONSOLE_OTLP_${name}_URL`];
  if (own !== undefined) {
    return {
      url: own,
      headers: parseHeaders(env.OPS_CONSOLE_OTLP_HEADERS),
      source: OtlpSource.Environment,
      variable: `OPS_CONSOLE_OTLP_${name}_URL`,
    };
  }
  const otelHeaders = () => ({
    ...parseHeaders(env.OTEL_EXPORTER_OTLP_HEADERS),
    ...parseHeaders(env[`OTEL_EXPORTER_OTLP_${name}_HEADERS`]),
  });
  const signalEndpoint = env[`OTEL_EXPORTER_OTLP_${name}_ENDPOINT`];
  if (signalEndpoint !== undefined) {
    return {
      url: signalEndpoint,
      headers: otelHeaders(),
      source: OtlpSource.Environment,
      variable: `OTEL_EXPORTER_OTLP_${name}_ENDPOINT`,
    };
  }
  if (env.OTEL_EXPORTER_OTLP_ENDPOINT !== undefined) {
    return {
      url: `${env.OTEL_EXPORTER_OTLP_ENDPOINT.replace(/\/+$/, '')}/v1/${signal}`,
      headers: otelHeaders(),
      source: OtlpSource.Environment,
      variable: 'OTEL_EXPORTER_OTLP_ENDPOINT',
    };
  }
  if (saved === null) return null;
  return { url: saved, headers: {}, source: OtlpSource.Settings, variable: null };
}

/** The URL with its user name, password and every query value replaced by `REDACTED`, for showing. */
export function redactUrl(text: string): string {
  if (!URL.canParse(text)) return 'REDACTED';
  const url = new URL(text);
  if (url.username !== '') url.username = 'REDACTED';
  if (url.password !== '') url.password = 'REDACTED';
  for (const name of [...new Set(url.searchParams.keys())]) url.searchParams.set(name, 'REDACTED');
  return url.toString();
}
