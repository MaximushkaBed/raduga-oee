/**
 * Адрес экрана 17: выбранный участник и открытое приглашение живут в query, чтобы панель переживала
 * перезагрузку. Две панели одновременно не открываются — иначе неясно, к чему относится «Сохранить».
 */
import { describe, expect, it } from 'vitest'
import { withMembersParam } from './searchParams'

const params = (s: string) => new URLSearchParams(s)

describe('withMembersParam', () => {
  it('ставит и заменяет параметр, сохраняя остальные', () => {
    expect(withMembersParam(params('tab=org'), 'member', 'm-1').toString()).toBe('tab=org&member=m-1')
    expect(withMembersParam(params('member=m-1'), 'member', 'm-2').toString()).toBe('member=m-2')
  })

  it('null удаляет параметр', () => {
    expect(withMembersParam(params('tab=org&member=m-1'), 'tab', null).toString()).toBe('member=m-1')
  })

  it('удаление отсутствующего параметра ничего не ломает', () => {
    expect(withMembersParam(params(''), 'invite', null).toString()).toBe('')
  })

  it('открытие участника закрывает приглашение', () => {
    expect(withMembersParam(params('invite=1'), 'member', 'm-1').toString()).toBe('member=m-1')
  })

  it('открытие приглашения закрывает участника', () => {
    expect(withMembersParam(params('member=m-1&tab=org'), 'invite', '1').toString()).toBe('tab=org&invite=1')
  })

  it('закрытие одной панели не трогает другую', () => {
    // взаимоисключение срабатывает только на открытие: закрытие участника не должно терять приглашение
    expect(withMembersParam(params('invite=1'), 'member', null).toString()).toBe('invite=1')
    expect(withMembersParam(params('member=m-1'), 'invite', null).toString()).toBe('member=m-1')
  })

  it('пустая строка — тоже не открытие: соседняя панель не закрывается', () => {
    expect(withMembersParam(params('invite=1'), 'member', '').toString()).toBe('invite=1&member=')
  })

  it('исходный объект не меняется: из него рендерится текущий экран', () => {
    const src = params('member=m-1')
    withMembersParam(src, 'invite', '1')
    expect(src.toString()).toBe('member=m-1')
  })
})
