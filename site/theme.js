'use strict';

// The site's theme: System (the computer's own setting), Light or Dark, chosen with the
// header's button and remembered in this browser. Loaded in <head>, before the page paints,
// so it never flashes the other theme. The screenshots follow the choice too.
(() => {
  const KEY = 'paddock-site-theme';
  const CHOICES = ['system', 'light', 'dark'];
  const NAMES = { system: 'System', light: 'Light', dark: 'Dark' };
  const DARK = '(prefers-color-scheme: dark)';
  const read = () => {
    try { return localStorage.getItem(KEY); } catch { return null; }
  };
  const write = (choice) => {
    try {
      if (choice === 'system') localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, choice);
    } catch { /* it just isn't remembered */ }
  };
  let choice = CHOICES.includes(read()) ? read() : 'system';

  function apply() {
    const root = document.documentElement;
    if (choice === 'system') delete root.dataset.theme;
    else root.dataset.theme = choice;
    // Each screenshot's dark picture: always, never, or as the computer says.
    for (const source of document.querySelectorAll('source[data-dark]')) {
      source.media = choice === 'dark' ? 'all' : choice === 'light' ? 'not all' : DARK;
    }
    const button = document.querySelector('[data-theme-toggle]');
    if (button) {
      const next = CHOICES[(CHOICES.indexOf(choice) + 1) % CHOICES.length];
      button.dataset.choice = choice;
      button.setAttribute('aria-label', `Theme: ${NAMES[choice]}. Switch to ${NAMES[next]}.`);
      button.title = `Theme: ${NAMES[choice]}`;
    }
  }

  apply();
  document.addEventListener('DOMContentLoaded', () => {
    const button = document.querySelector('[data-theme-toggle]');
    if (button) {
      button.hidden = false;
      button.addEventListener('click', () => {
        choice = CHOICES[(CHOICES.indexOf(choice) + 1) % CHOICES.length];
        write(choice);
        apply();
      });
    }
    apply();
  });
  // Another tab changed it.
  addEventListener('storage', (event) => {
    if (event.key !== KEY) return;
    choice = CHOICES.includes(event.newValue) ? event.newValue : 'system';
    apply();
  });
})();
