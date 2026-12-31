import { BrandIcon } from '../components/ui/brand-icon';
import type { BrandSlug } from '../components/ui/brands';

/** Read from an image, a program or a tool's name; the first that matches wins. */
const HINTS: [RegExp, BrandSlug][] = [
  [/postgres|postgis|pgvector|timescale|pgbouncer/, 'postgresql'],
  [/mongo/, 'mongodb'],
  [/redis|valkey/, 'redis'],
  [/clickhouse/, 'clickhouse'],
  [/kafka|redpanda/, 'apachekafka'],
  [/mariadb/, 'mariadb'],
  [/mysql|percona/, 'mysql'],
  [/cockroach/, 'cockroachlabs'],
  [/influx/, 'influxdb'],
  [/trino/, 'trino'],
  [/sqlite/, 'sqlite'],
  [/opentofu|^tofu/, 'opentofu'],
  [/terraform/, 'terraform'],
  [/helm/, 'helm'],
  [/kube|k3s|k8s|minikube|microk8s/, 'kubernetes'],
  [/docker|containerd/, 'docker'],
  [/nginx/, 'nginx'],
  [/^node\b|\/node\b|nodejs|pm2/, 'nodejs'],
  [/loki/, 'loki'],
  [/opentelemetry|otel/, 'opentelemetry'],
  [/datadog/, 'datadog'],
  [/newrelic/, 'newrelic'],
  [/sentry/, 'sentry'],
  [/supabase/, 'supabase'],
  [/jenkins/, 'jenkins'],
  [/gitlab/, 'gitlab'],
  [/cloudflare/, 'cloudflare'],
  [/gcloud/, 'googlecloud'],
  [/^aws/, 'aws'],
  [/^az(ure)?\b/, 'azure'],
];

export function brandOf(name: string): BrandSlug | null {
  const text = name.toLowerCase();
  return HINTS.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}

/** The mark of what a row runs, read from `of`; the first letter of its name where the console knows no mark. */
export function Mark({ of, name }: { of: string; name: string }) {
  const brand = brandOf(of) ?? brandOf(name);
  if (brand) return <BrandIcon brand={brand} size="sm" />;
  return (
    <span
      aria-hidden
      className="inline-flex size-6 flex-none items-center justify-center rounded-md bg-neutral-200 font-mono text-[11px] font-bold text-neutral-700 uppercase"
    >
      {name.replace(/^[^A-Za-z0-9]+/, '').charAt(0)}
    </span>
  );
}
