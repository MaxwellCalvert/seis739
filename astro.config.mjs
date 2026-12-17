import mdx from '@astrojs/mdx';
import sitemap from '@astrojs/sitemap';
import { defineConfig, fontProviders } from 'astro/config';

export default defineConfig({
  site: 'https://localhost',
  integrations: [mdx(), sitemap()],
  fonts: [
    {
      provider: fontProviders.fontsource(),
      name: 'Cascadia Code',
      cssVariable: '--font-cascadia-code',
      fallbacks: ['monospace'],
    },
    {
      provider: fontProviders.fontsource(),
      name: 'VT323',
      cssVariable: '--font-vt323',
      fallbacks: ['monospace'],
    },
  ],
});
