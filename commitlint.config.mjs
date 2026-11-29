import noAiAttribution from './scripts/commitlint-no-ai-attribution.cjs'

export default {
  extends: ['@commitlint/config-conventional'],
  plugins: [noAiAttribution],
  rules: { 'no-ai-attribution': [2, 'always'] }
}
