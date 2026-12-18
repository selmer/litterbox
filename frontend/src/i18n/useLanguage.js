import { useContext } from 'react'
import { LanguageContext } from './languageContextObject'
import { DEFAULT_LANGUAGE, LANGUAGES } from './translations'
import { createTranslator } from './languageUtils'

const fallbackContext = {
  language: DEFAULT_LANGUAGE,
  locale: LANGUAGES.find(item => item.code === DEFAULT_LANGUAGE).locale,
  languages: LANGUAGES,
  setLanguage: () => {},
  t: createTranslator(DEFAULT_LANGUAGE),
}

export function useLanguage() {
  const context = useContext(LanguageContext)
  return context ?? fallbackContext
}
