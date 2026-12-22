import { z } from 'zod';

/** The page function the menu script calls; the daemon answers it with the index the operator chose. */
export const SELECT_BINDING = '__opsConsoleSelectMenu';

/**
 * Headless Chrome draws a `<select>`'s menu in a popup that the screencast never shows, so a click on one showed nothing.
 * This script, in every page of a Session's Chrome, takes the press on a single-choice select in the top frame, asks the
 * daemon (which asks the panel to draw the menu), and sets the option chosen with the events a person's pick fires.
 */
export const SELECT_MENU_SCRIPT = `(() => {
  if (window !== window.top) return;
  document.addEventListener('mousedown', (event) => {
    if (event.button !== 0 || typeof window.${SELECT_BINDING} !== 'function') return;
    const select = event.target instanceof Element ? event.target.closest('select') : null;
    if (!select || select.multiple || select.size > 1 || select.disabled) return;
    event.preventDefault();
    select.focus();
    const box = select.getBoundingClientRect();
    const options = [...select.options].map((option) => ({
      label: option.label || option.text,
      value: option.value,
      disabled: option.disabled,
      group: option.parentElement instanceof HTMLOptGroupElement ? option.parentElement.label : null,
    }));
    window.${SELECT_BINDING}({
      options,
      selected: select.selectedIndex,
      box: { x: box.left, y: box.top, width: box.width, height: box.height },
    }).then((index) => {
      if (typeof index !== 'number' || index < 0 || index >= select.options.length || index === select.selectedIndex) return;
      select.selectedIndex = index;
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }, () => {});
  }, true);
})();`;

/** What the page sends: parsed once here, since the page's own script can call the binding too. */
export const selectRequestSchema = z.object({
  options: z
    .array(
      z.object({
        label: z.string().max(500),
        value: z.string().max(2000),
        disabled: z.boolean(),
        group: z.string().max(500).nullable(),
      }),
    )
    .max(2000),
  selected: z.number().int(),
  box: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
});
export type SelectRequest = z.infer<typeof selectRequestSchema>;
