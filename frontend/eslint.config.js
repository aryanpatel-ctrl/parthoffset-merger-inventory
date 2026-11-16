import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'

export default [
  { ignores: ['dist'] },
  {
    files: ['**/*.{js,jsx}'],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
      parserOptions: {
        ecmaVersion: 'latest',
        ecmaFeatures: { jsx: true },
        sourceType: 'module',
      },
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...js.configs.recommended.rules,
      ...reactHooks.configs.recommended.rules,
      'no-unused-vars': ['error', { varsIgnorePattern: '^[A-Z_]' }],
      'react-refresh/only-export-components': [
        'warn',
        { allowConstantExport: true },
      ],
    },
  },
  // The messages standard (backend/docs/erp-ui-analytics-plan.md section 4b), held in the modules moved to it: a toast
  // says what happened (never "Success" / "Error"), and the server's reason is read one way (getErrorMessage)
  {
    files: ['src/modules/inventory/**/*.{js,jsx}', 'src/modules/manufacturing/**/*.{js,jsx}', 'src/modules/production/**/*.{js,jsx}', 'src/shared/**/*.{js,jsx}'],
    rules: {
      'no-restricted-syntax': ['error',
        {
          selector: "CallExpression[callee.name=/^show(Success|Error|Warning|Info)$/] > Literal:first-child[value=/^(Success|Error|Failed|Warning|Validation Error)$/]",
          message: 'A toast title says what happened ("GRN-0004 saved", "GRN not saved"), never "Success" or "Error".',
        },
        {
          selector: "MemberExpression[property.name='errors'][object.property.name='data']",
          message: 'The server never sends data.errors: read its reason with getErrorMessage(err, fallback) (api/query/queryClient).',
        },
        {
          selector: "MemberExpression[property.name='data'][object.property.name='response']",
          message: 'The API client is fetch, not axios (no error.response): read the reason with getErrorMessage(err, fallback).',
        },
      ],
    },
  },
]
