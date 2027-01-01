import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores([
    'build',
    'build/**',
    'dist',
    'coverage',
    '.dev',
    '.dev/**',
    '.wao',
    '.wao/**',
    '.wao-worktrees',
    '.wao-worktrees/**',
    '.tmp',
    '.tmp/**',
    '.pytest_cache',
    '.ruff_cache',
    '.serena',
    '.archive',
    '.strategy',
    '.experiments',
    '.omo',
    '.benchmarks',
    '.codegraph',
    '.impeccable',
    '.inspiration',
    '.kimi',
    '.maestro',
    '.playwright-mcp',
    '.sisyphus',
  ]),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
      parserOptions: {
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'react-hooks/set-state-in-effect': 'off',
      'react-refresh/only-export-components': 'off',
    },
  },
])
