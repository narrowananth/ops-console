// Which parts of the repository a list of changed files touches: the app, the site or both.

/** What the site is built from besides `site/`. The Connectors tile counts the app's own list. */
const SITE = /^(site\/|PRIVACY\.md$|TERMS\.md$|wrangler\.jsonc$)/;
const SITE_READS = /^shared\/src\/connectors\.ts$/;
const APP = /^((backend|frontend|cli|desktop|shared|patches)\/|install\.(sh|ps1)$)/;
const DOCS = /^(docs\/|[^/]+\.md$)/;

export const touchesSite = (files) => files.some((file) => SITE.test(file) || SITE_READS.test(file));
export const touchesApp = (files) => files.some((file) => APP.test(file));

/** Only the site and docs changed, so the app's tests have nothing new to say. */
export const onlySite = (files) => files.length > 0 && files.every((file) => SITE.test(file) || DOCS.test(file));
