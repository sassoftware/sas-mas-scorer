// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// ESLint flat config (ESLint 10, typescript-eslint 8). The same rule set as the
// former .eslintrc.cjs: ESLint and typescript-eslint recommended, and the two
// classic React hooks rules.
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';

export default tseslint.config(
  {
    ignores: ['dist', 'dist-jobdef', 'release', 'electron/dist', 'electron/.test-dist', 'node_modules', 'vite.config.ts'],
  },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.browser, ...globals.node },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      // eslint-plugin-react-hooks 7's recommended set adds the React Compiler
      // rules; this project keeps the two classic ones it has always used.
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      // Fast-Refresh-only lint. Several modules deliberately co-locate a context
      // provider with its hook (e.g. SasAuthContext + useSasAuth), which trips
      // this rule for no correctness benefit — off project-wide.
      'react-refresh/only-export-components': 'off',
      // Prefer the TypeScript-aware unused-vars rule; allow intentional _-prefixed
      // throwaways (matches the existing `_e`, `_arr`, etc. conventions in code).
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },
);
