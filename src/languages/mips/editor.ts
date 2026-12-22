import * as monaco from 'monaco-editor'

/**
 * Registers a minimal Monarch tokenizer for MIPS (SPIM) assembly with Monaco.
 * Monaco has no built-in MIPS mode, so `useMonacoEditor` created its editor
 * with `language: 'cpp'` unconditionally — MIPS source was rendered with C++
 * colorization (directives read as preprocessor, registers/mnemonics/labels
 * as plain identifiers). This gives MIPS its own language id with a small
 * tokenizer covering the tokens that actually appear in the templates:
 * comments, directives, registers, labels, numbers, strings, and
 * mnemonics/identifiers.
 *
 * Guarded against re-registration (module scope runs once per session, but
 * Vite HMR can re-execute this module) — `monaco.languages.register` would
 * otherwise duplicate the language id, and re-defining the tokens provider
 * is wasted work at best.
 */
export function registerMipsLanguage(): void {
  if (monaco.languages.getLanguages().some(l => l.id === 'mips'))
    return

  monaco.languages.register({ id: 'mips' })

  monaco.languages.setMonarchTokensProvider('mips', {
    ignoreCase: false,
    defaultToken: '',
    tokenizer: {
      root: [
        [/#.*$/, 'comment'],
        [/\.[a-z_]+/, 'keyword.directive'], // .data .text .word .globl .asciiz …
        [/\$(?:zero|at|gp|sp|fp|ra|[vk][01]|a[0-3]|t\d|s[0-7]|\d{1,2})\b/, 'variable.predefined'], // registers
        // [A-Z_a-z] is deliberately dual-case, not a stand-in for the `i` flag: Monarch's
        // Rule.setRegex (monaco-editor's monarchCompile.js) reads only `.source` off this
        // literal and recompiles it using the tokenizer-level `ignoreCase` (false, above) — a
        // per-rule `i` flag would be silently discarded, so this rule would stop matching
        // uppercase labels.
        // eslint-disable-next-line regexp/use-ignore-case
        [/^[ \t]*[A-Z_a-z]\w*:/, 'type.identifier'], // labels at line start
        [/\b(?:0x[0-9a-fA-F]+|-?\d+)\b/, 'number'],
        [/"(?:[^"\\]|\\.)*"/, 'string'],
        // Same reason as the label rule above.
        // eslint-disable-next-line regexp/use-ignore-case
        [/[A-Z_a-z]\w*\b/, 'keyword'], // mnemonics / identifiers
        [/[,()]/, 'delimiter'],
      ],
    },
  })

  monaco.languages.setLanguageConfiguration('mips', { comments: { lineComment: '#' } })
}

registerMipsLanguage()
