import type { EffectTarget } from '~/language-support/contract/effects'
import type { Loc, ValuesLens } from '~/language-support/contract/values'

/** Match an effect without inventing addresses for object fields. */
export function effectMatches(targets: readonly EffectTarget[], loc: Loc, values: ValuesLens | null): boolean {
  return targets.some((target) => {
    if (target.kind === 'byte')
      return loc.address !== null && loc.address >= target.address && loc.address < target.address + target.length
    if (target.kind !== 'value')
      return false
    if (!target.path?.length)
      return target.loc.key === loc.key
    const node = values?.at(loc)
    return node?.root.loc.key === target.loc.key
      && node.path.length === target.path.length
      && node.path.every((part, i) => part === target.path![i])
  })
}
