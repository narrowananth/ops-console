import type { Page } from '@playwright/test';

type Row = {
  id: string;
  severity: string;
  status: string;
  connector: string;
  http_status: number | null;
  last_seen_at: string;
  scan_overdue: boolean;
  title: string;
  log_line: string;
  suspicious: string | null;
  route: { method: string; path: string } | null;
  service: { name: string };
};

const SEVERITIES = ['high', 'medium', 'low'];
const isClosed = (alert: Row) => ['resolved', 'dismissed'].includes(alert.status);
const countsOf = (alerts: Row[]) =>
  Object.fromEntries(SEVERITIES.map((severity) => [severity, alerts.filter((a) => a.severity === severity).length]));

/** Answers the Alerts list and its overview from `alerts` the way the API does: filtered, counted and in pages. */
export async function routeAlertList(page: Page, alerts: Row[]) {
  const asked: URLSearchParams[] = [];
  const ofCodes = (query: URLSearchParams) => (alert: Row) => {
    const codes = query.get('codes')?.split(',').map(Number);
    return !codes || (alert.http_status !== null && codes.includes(alert.http_status));
  };
  await page.route(/\/api\/alerts\/overview(\?.*)?$/, (route) => {
    const query = new URL(route.request().url()).searchParams;
    const open = alerts.filter((alert) => !isClosed(alert));
    const data = [...new Set(open.map((alert) => alert.connector))].map((connector) => {
      const mine = open.filter((alert) => alert.connector === connector);
      const late = mine.filter((alert) => alert.scan_overdue).map((alert) => alert.service.name);
      return { connector, counts: countsOf(mine.filter(ofCodes(query))), overdue: [...new Set(late)].sort() };
    });
    return route.fulfill({ json: { data } });
  });
  await page.route(/\/api\/alerts(\?.*)?$/, (route) => {
    const query = new URL(route.request().url()).searchParams;
    asked.push(query);
    const words = (query.get('q') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const matches = alerts.filter((alert) => {
      const text = [
        alert.route?.method,
        alert.route?.path,
        alert.title,
        alert.log_line,
        alert.http_status,
        alert.service.name,
        alert.status,
        alert.suspicious && 'suspicious',
      ]
        .join(' ')
        .toLowerCase();
      return (
        (query.get('scope') === 'all' || !isClosed(alert)) &&
        (!query.has('connector') || query.get('connector') === alert.connector) &&
        (!query.has('suspicious') || alert.suspicious !== null) &&
        ofCodes(query)(alert) &&
        words.every((word) => text.includes(word))
      );
    });
    const listed = matches
      .filter((alert) => !query.has('severity') || query.get('severity')?.split(',').includes(alert.severity))
      .sort(
        (a, b) =>
          SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) ||
          b.last_seen_at.localeCompare(a.last_seen_at),
      );
    const from = Number(query.get('cursor') ?? 0);
    const to = from + Number(query.get('limit') ?? 50);
    return route.fulfill({
      json: {
        data: listed.slice(from, to),
        meta: { next_cursor: to < listed.length ? String(to) : null, counts: countsOf(matches) },
      },
    });
  });
  return asked;
}
