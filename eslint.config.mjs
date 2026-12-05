import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import pluginVue from 'eslint-plugin-vue';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'node_modules/**',
      '.photo-culler/**',
      '原始照片/**',
      '筛选结果/**',
      'doc/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...pluginVue.configs['flat/recommended'],
  prettier,
  {
    files: ['**/*.vue'],
    languageOptions: {
      parserOptions: { parser: tseslint.parser },
      globals: { ...globals.browser },
    },
    rules: {
      // 未定义的变量交给 TypeScript 检查（和 typescript-eslint 对 .ts 的处理一致）
      'no-undef': 'off',
      // 计划里定下的组件名；Lightbox 是行话里的一个词
      'vue/multi-word-component-names': ['error', { ignores: ['Lightbox'] }],
    },
  },
  {
    files: ['src/web/**', 'vite.config.ts'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ['src/server/**', 'src/shared/**', 'scripts/**', 'test/**', 'eslint.config.mjs'],
    languageOptions: { globals: { ...globals.node } },
  },
);
