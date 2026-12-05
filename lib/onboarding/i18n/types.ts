export type Lang = 'sv' | 'en'

export const DEFAULT_LANG: Lang = 'sv'
export const SUPPORTED_LANGS: Lang[] = ['sv', 'en']

export function isLang(value: unknown): value is Lang {
  return value === 'sv' || value === 'en'
}
