import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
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
    // Tests poke at loosely typed wire responses; `any` there is a convenience, not a design hole.
    files: ['**/test/**'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
);
