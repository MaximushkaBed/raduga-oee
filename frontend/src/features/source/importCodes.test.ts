/** Коды проверки пакета импорта → понятный текст; незнакомый код не теряется и не показывается голым. */
import { describe, expect, it } from 'vitest'
import { codeTitle } from './importCodes'

describe('codeTitle', () => {
  it('известный код — понятная фраза', () => {
    expect(codeTitle('no_signal')).toBe('есть интервалы без связи (данные неполные)')
    expect(codeTitle('encoding_not_utf8')).toBe('файл не в кодировке UTF-8')
  })

  it('суффикс после двоеточия — уточнение в скобках, ищется по части до двоеточия', () => {
    expect(codeTitle('state_overlap:S01')).toBe('интервалы состояний пересекаются (S01)')
  })

  it('незнакомый код — общая фраза и сам код целиком', () => {
    expect(codeTitle('brand_new_code')).toBe('строка не прошла проверку (код brand_new_code)')
    expect(codeTitle('brand_new_code:x')).toBe('строка не прошла проверку (код brand_new_code:x)')
  })
})
