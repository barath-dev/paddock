'use strict';

// The header on both pages. It gets a line under it once the page has scrolled. On a phone
// it takes two rows, so it steps out of the way while you read down the page and comes back
// as soon as you scroll up (or when a key brings focus into it, in style.css).
(() => {
  const top = document.querySelector('.top');
  if (!top) return;
  const root = document.documentElement;
  const narrow = matchMedia('(max-width: 760px)');
  const GIVE = 24;
  let ref = scrollY;
  let jumping = 0;
  const away = (on) => root.classList.toggle('is-header-away', on);
  const isAway = () => root.classList.contains('is-header-away');

  function onScroll() {
    const y = scrollY;
    top.classList.toggle('is-stuck', y > 4);
    if (jumping) {
      // A section link is scrolling the page: wait until it lands.
      clearTimeout(jumping);
      jumping = setTimeout(landed, 160);
      return;
    }
    if (!narrow.matches || y < 160) { away(false); ref = y; return; }
    // Follow the furthest point in the direction it's going; turning back by GIVE switches.
    if (isAway() ? y > ref : y < ref) ref = y;
    else if (Math.abs(y - ref) > GIVE) { away(!isAway()); ref = y; }
  }
  function landed() {
    jumping = 0;
    ref = scrollY;
    if (scrollY < 160) away(false);
  }

  // A link to a section of this page: the header steps away first, so the section lands
  // at the top of the screen rather than under it.
  top.addEventListener('click', (event) => {
    const a = event.target.closest('a[href*="#"]');
    if (!a || !narrow.matches || a.pathname !== location.pathname) return;
    away(true);
    clearTimeout(jumping);
    jumping = setTimeout(landed, 500);
  });

  addEventListener('scroll', onScroll, { passive: true });
  narrow.addEventListener('change', () => { if (!narrow.matches) away(false); });
  onScroll();
})();
