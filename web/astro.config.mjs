// paddockcli.com: static pages built by Astro. BoardUI's React components render to HTML at
// build time, and only the parts people use (the leaderboard, the theme button) load React.
import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  site: 'https://paddockcli.com',
  integrations: [react()],
  // Astro's own toolbar would sit over the page while checking it on this computer.
  devToolbar: { enabled: false },
  vite: { plugins: [tailwindcss()] },
});
