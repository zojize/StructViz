import antfu from '@antfu/eslint-config'

export default antfu(
  {
    unocss: true,
    formatters: true,
    ignores: [
      'docs/**',
      'plan.md',
      'test-results/**',
      // JavaScript teaching templates are loaded as `?raw` source and run by the
      // jsInterp teaching-subset interpreter — they're sample code shown to
      // learners (idiomatic semicolons, `let`, etc.), not project source, so the
      // project's no-semi style rules don't apply.
      'src/languages/javascript/templates/*.js',
    ],
    rules: {
      'style/yield-star-spacing': ['error', 'after'],
      'style/generator-star-spacing': ['error', { before: false, after: true }],
    },
  },
)
