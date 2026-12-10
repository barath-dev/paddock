'use strict';

// The header, on every page. Served as it is rather than bundled: Astro 7.4's build can't find
// a bundled page script (see Site.astro).
(() => {
  // On a phone it takes two rows, so it steps out of the way while you read down the page and
  // comes back as soon as you scroll up (or when a key brings focus into it). A link to a
  // section of this page sends it away first, so the section lands at the top of the screen
  // rather than under it.
  const top = document.querySelector('[data-top]');
  const root = document.documentElement;
  const narrow = matchMedia('(width < 40rem)');
  const GIVE = 24;
  let ref = scrollY;
  let jumping = 0;
  const away = (on) => root.classList.toggle('is-header-away', on);
  const isAway = () => root.classList.contains('is-header-away');
  function landed() {
    jumping = 0;
    ref = scrollY;
    if (scrollY < 160) away(false);
  }
  addEventListener(
    'scroll',
    () => {
      const y = scrollY;
      if (jumping) {
        // A section link is scrolling the page: wait until it lands.
        clearTimeout(jumping);
        jumping = setTimeout(landed, 160);
        return;
      }
      if (!narrow.matches || y < 160) {
        away(false);
        ref = y;
        return;
      }
      // Follow the furthest point in the direction it's going; turning back by GIVE switches.
      if (isAway() ? y > ref : y < ref) ref = y;
      else if (Math.abs(y - ref) > GIVE) {
        away(!isAway());
        ref = y;
      }
    },
    { passive: true },
  );
  if (top) {
    top.addEventListener('click', (event) => {
      const a = event.target.closest('a[href*="#"]');
      if (!a || !narrow.matches || a.pathname !== location.pathname) return;
      away(true);
      clearTimeout(jumping);
      jumping = setTimeout(landed, 500);
    });
  }
  narrow.addEventListener('change', () => {
    if (!narrow.matches) away(false);
  });

  // On the homepage, the link for the section crossing the middle of the window is marked.
  const links = [...document.querySelectorAll('nav a[data-section]')];
  const sections = links.map((a) => document.getElementById(a.dataset.section)).filter(Boolean);
  if (!sections.length) return;
  const mark = (id) => {
    for (const a of links) {
      const on = a.dataset.section === id;
      a.toggleAttribute('data-current', on);
      if (on) a.setAttribute('aria-current', 'true');
      else a.removeAttribute('aria-current');
    }
  };
  const spy = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) if (entry.isIntersecting) mark(entry.target.id);
    },
    { rootMargin: '-45% 0px -54% 0px' },
  );
  sections.forEach((s) => spy.observe(s));
  addEventListener('scroll', () => scrollY < 200 && mark(null), { passive: true });
})();
