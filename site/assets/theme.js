// Runs in <head>, after the icon links and before the page paints. The visitor's choice wins; with none stored the
// page follows the OS. The favicon swaps with the theme, so the tab shows the same logo as the header.
(() => {
  const root = document.documentElement;
  const os = window.matchMedia('(prefers-color-scheme: dark)');
  const stored = () => {
    try {
      const value = localStorage.getItem('theme');
      return value === 'dark' || value === 'light' ? value : null;
    } catch {
      return null;
    }
  };
  const press = (theme) => {
    for (const button of document.querySelectorAll('[data-theme-toggle]')) {
      button.setAttribute('aria-pressed', String(theme === 'dark'));
    }
  };
  const apply = (theme) => {
    root.dataset.theme = theme;
    for (const link of document.querySelectorAll('link[rel="icon"]')) link.remove();
    const icon = document.createElement('link');
    icon.rel = 'icon';
    icon.type = 'image/svg+xml';
    icon.href = theme === 'dark' ? '/assets/favicon-dark.svg' : '/assets/favicon.svg';
    document.head.append(icon);
    press(theme);
  };

  apply(stored() ?? (os.matches ? 'dark' : 'light'));
  os.addEventListener('change', (event) => {
    if (stored() === null) apply(event.matches ? 'dark' : 'light');
  });
  document.addEventListener('DOMContentLoaded', () => press(root.dataset.theme));
  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element) || event.target.closest('[data-theme-toggle]') === null) return;
    const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
    try {
      localStorage.setItem('theme', next);
    } catch {}
    apply(next);
  });
})();
