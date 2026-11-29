const COLUMNS = '@2xl:grid-cols-2 @4xl:grid-cols-3';
const COLUMNS_COLLAPSED = `${COLUMNS} @min-[77.5rem]:grid-cols-4`;

/**
 * The columns of a page of cards, to go on a grid inside an `@container`: one, two from 42rem of room, three from 56rem,
 * and a fourth only when the sidebar is collapsed and there are 77.5rem. An open sidebar tops out at three, and a laptop
 * never gets cards under about 300 px.
 */
export function cardColumns(collapsed: boolean): string {
  return collapsed ? COLUMNS_COLLAPSED : COLUMNS;
}
