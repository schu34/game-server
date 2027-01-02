import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import importX from 'eslint-plugin-import-x';
import tseslint from 'typescript-eslint';

export default defineConfig(
  { ignores: ['**/node_modules/', '**/dist/', '.claude/'] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    rules: {
      // A leading underscore marks a binding as deliberately unused, e.g. `const { a: _, ...rest } = obj`.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_' },
      ],
      // A relative path could reach into another package without declaring it. `#src/` can't leave its own.
      'no-restricted-syntax': [
        'error',
        {
          selector:
            ':matches(ImportDeclaration, ExportNamedDeclaration, ExportAllDeclaration, ImportExpression, TSImportType)[source.value=/^[.\\u002F]|\\u002F\\.\\.\\u002F/]',
          message: "Import this package's own files as '#src/…' or '#test/…', and other packages by name.",
        },
      ],
    },
  },
  {
    // pnpm links dev dependencies for the whole package, so only this keeps them out of `src/`.
    plugins: { 'import-x': importX },
    settings: { 'import-x/internal-regex': '^#(src|test)/' }, // a package's own files need no declaration
    rules: {
      'import-x/no-extraneous-dependencies': [
        'error',
        {
          devDependencies: ['**/test/**', '**/cli/**', '**/bench/**', '**/*.config.{js,ts}'],
          includeTypes: true,
        },
      ],
    },
  },
  {
    // Tests poke at loosely typed wire responses; `any` there is a convenience, not a design hole.
    files: ['**/test/**'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
);
