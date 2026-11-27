import tseslint from 'typescript-eslint';
export default [
  { ignores: ['dist/**', 'benchmarks/results/**'] },
  ...tseslint.configs.recommended,
];
