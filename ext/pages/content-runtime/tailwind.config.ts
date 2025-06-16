import baseConfig from '@extension/tailwindcss-config';
import type { Config } from 'tailwindcss/types/config';

export default {
  ...baseConfig,
  content: ['./src/**/*.{js,ts,jsx,tsx}'],
} as Config;
