import { act, fireEvent, render, screen } from '@testing-library/react'

import type { Tooltip as TooltipType } from './Tooltip'

let Tooltip: typeof TooltipType

beforeAll(() => {
  // `Tooltip` reads hover support once, at import. jsdom counts every focus as focus-visible.
  Object.defineProperty(window, 'matchMedia', { value: () => ({ matches: true }) })
  Tooltip = require('./Tooltip').Tooltip
})

// A real wait after positioning takes jsdom over 10s.
beforeEach(() => jest.useFakeTimers())
afterEach(() => jest.useRealTimers())

const press = (key: string) => fireEvent.keyDown(document.body, { key })
const focus = () => act(() => screen.getByRole('button').focus())
const tooltip = () => screen.queryByRole('tooltip')

const setup = (props: { open?: boolean; expanded?: boolean } = {}) =>
  render(
    <Tooltip title="Bold" open={props.open}>
      <button type="button" aria-haspopup="menu" aria-expanded={props.expanded ?? false}>
        B
      </button>
    </Tooltip>
  )

describe('Tooltip on keyboard focus', () => {
  it('opens when a key moves focus to the trigger, and a key on it closes it', () => {
    setup()
    press('Tab')
    focus()
    expect(tooltip()).toHaveTextContent('Bold')
    fireEvent.keyDown(screen.getByRole('button'), { key: 'Enter' })
    act(() => jest.runOnlyPendingTimers())
    expect(tooltip()).not.toBeInTheDocument()
  })

  it.each([
    ['Escape returns focus', () => press('Escape')],
    ['a pointer press moves focus', () => fireEvent.pointerDown(document.body)]
  ])('stays closed when %s', (_name, interrupt) => {
    setup()
    press('Tab')
    interrupt()
    focus()
    expect(tooltip()).not.toBeInTheDocument()
  })

  it.each([
    ['the menu of the trigger is open', { expanded: true }],
    ['the caller controls it', { open: false }]
  ])('stays closed when %s', (_name, props) => {
    setup(props)
    press('Tab')
    focus()
    expect(tooltip()).not.toBeInTheDocument()
  })
})
