import { defineConfig, minimal2023Preset } from '@vite-pwa/assets-generator/config';

// Padded variants default to a white background.
const resizeOptions = { background: '#000' };

export default defineConfig({
  preset: {
    ...minimal2023Preset,
    // The source SVG already has its own margin.
    transparent: { ...minimal2023Preset.transparent, sizes: [192, 512], padding: 0 },
    maskable: { ...minimal2023Preset.maskable, resizeOptions },
    apple: { ...minimal2023Preset.apple, padding: 0, resizeOptions },
  },
  images: ['public/icon.svg'],
});
