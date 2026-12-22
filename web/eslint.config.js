import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  // _angular is the old app, kept as the behaviour spec until every page is ported.
  { ignores: ['dist', '_angular', 'node_modules'] },
  js.configs.recommended,
  tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
  {
    rules: {
      // TypeScript already reports unused names (noUnusedLocals); the rule would say it twice.
      '@typescript-eslint/no-unused-vars': 'off',
      // "No `any` escapes": an explicit any is an error, not a warning.
      '@typescript-eslint/no-explicit-any': 'error',
      // A value import that is only a type would be kept by verbatimModuleSyntax and pulled into the bundle.
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
);
