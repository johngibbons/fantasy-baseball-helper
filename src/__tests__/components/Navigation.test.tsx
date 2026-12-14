import { activeHref } from '../../components/Navigation'

jest.mock('next/navigation', () => ({ usePathname: () => '/' }))

describe('activeHref', () => {
  it.each([
    ['/', '/'],
    ['/keepers', '/keepers'],
    ['/keepers/lab', '/keepers/lab'],
    ['/draft/results', '/draft'],
    ['/player/123', null],
    ['/playersx', null],
  ])('%s highlights %s', (path, href) => {
    expect(activeHref(path)).toBe(href)
  })
})
