/** `/Users/me/Code/orders` as `~/Code/orders`: the console runs on the operator's Mac, whose home folders sit in /Users. */
export function tidyPath(path: string): string {
  return path.replace(/^\/Users\/[^/]+(?=\/|$)/, '~');
}
