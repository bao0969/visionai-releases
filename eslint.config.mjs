import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // electron/ is a separate package. Linting main-process code with a config
  // built for React in a browser reports failures that mean nothing there.
  globalIgnores(['.next/**', 'out/**', 'build/**', 'next-env.d.ts', 'electron/**', '.pnpm-store/**']),
]);

export default eslintConfig;
