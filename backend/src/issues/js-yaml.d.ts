/** The one call of `js-yaml` the console makes; the package ships no types. */
declare module 'js-yaml' {
  export function load(text: string): unknown;
}
