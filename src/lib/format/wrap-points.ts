/**
 * Splits a name into pieces after each ".", "_" or "-", so markup can put a
 * <wbr> between them. Narrow layouts then wrap "Virtuous.Proletariat" at the
 * dot instead of mid-word.
 */
export function wrapPoints(name: string): string[] {
  return name.split(/(?<=[._-])(?=.)/)
}
