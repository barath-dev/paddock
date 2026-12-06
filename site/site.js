'use strict';

// Tabs (the install line's system, and the four layouts), the copy buttons, and Windows
// picked first on a Windows computer. The page works without any of it: the first tab
// of each is showing, and the install line can be selected and copied by hand.
(() => {
  function tabs(list, { onShow } = {}) {
    const buttons = [...list.querySelectorAll('[role="tab"]')];
    const show = (button, focus) => {
      for (const other of buttons) {
        const on = other === button;
        other.setAttribute('aria-selected', String(on));
        other.tabIndex = on ? 0 : -1;
        document.getElementById(other.getAttribute('aria-controls')).hidden = !on;
      }
      if (focus) button.focus();
      if (onShow) onShow(document.getElementById(button.getAttribute('aria-controls')));
    };
    list.addEventListener('click', (event) => {
      const button = event.target.closest('[role="tab"]');
      if (button && button.getAttribute('aria-selected') !== 'true') show(button, false);
    });
    list.addEventListener('keydown', (event) => {
      const at = buttons.indexOf(document.activeElement);
      if (at < 0) return;
      const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: buttons.length - 1 }[event.key];
      if (to === undefined) return;
      event.preventDefault();
      show(buttons[(to + buttons.length) % buttons.length], true);
    });
    return { show: (button) => show(button, false) };
  }

  const system = document.querySelector('.os');
  const systemTabs = tabs(system);
  if (/Windows/i.test(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent)) {
    systemTabs.show(document.getElementById('os-win'));
  }

  tabs(document.querySelector('.layouts'), {
    onShow: (panel) => {
      panel.classList.remove('enter');
      void panel.offsetWidth; // so the fade starts again
      panel.classList.add('enter');
    },
  });

  for (const button of document.querySelectorAll('[data-copy]')) {
    button.addEventListener('click', async () => {
      const code = button.parentElement.querySelector('code');
      try {
        await navigator.clipboard.writeText(code.textContent.trim());
        button.textContent = 'Copied';
      } catch {
        // No clipboard here: select the line, so it can be copied by hand.
        getSelection().selectAllChildren(code);
        button.textContent = 'Selected';
      }
      clearTimeout(button.reset);
      button.reset = setTimeout(() => { button.textContent = 'Copy'; }, 2000);
    });
  }
})();
