import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // electron/ is a separate package. Linting main-process code with a config
  // built for React in a browser reports failures that mean nothing there.
  // public/models/ holds shipped model assets, including MediaPipe's
  // Emscripten-generated runtime copied verbatim from the npm package (and
  // pinned to it by app/pose-assets.test.ts). Editing it to satisfy a linter
  // would break that byte-for-byte check.
  // Claude's nested checkouts are separate revisions, not source of this build.
  globalIgnores(['.claude/**', 'work/**', '.next/**', 'out/**', 'build/**', 'next-env.d.ts', 'electron/**', '.pnpm-store/**', 'public/models/**']),
]);

export default eslintConfig;
