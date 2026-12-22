import type { LanguageDefinition } from './definition'
import cpp from '~/languages/cpp'
import javascript from '~/languages/javascript'
import mips from '~/languages/mips'

/** The sole built-in language list. Hosts consume definitions, never runtimes. */
export const languages: readonly LanguageDefinition[] = [cpp, mips, javascript]
