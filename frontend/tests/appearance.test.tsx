// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, act } from '@testing-library/react'
import { Appearance } from '../src/Appearance'

const key = 'shangzhi:appearance:v1'
const root = document.documentElement
function fromOtherTab(value: string) {
  localStorage.setItem(key, value)
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }))
  })
}
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  fromOtherTab('{}')
  localStorage.clear()
})
function open() {
  // jsdom does not implement the modal top layer.
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value() {
        this.open = true
      },
    },
    close: {
      configurable: true,
      value() {
        this.open = false
      },
    },
  })
  render(<Appearance />)
  fireEvent.click(screen.getByRole('button', { name: '外观设置' }))
}
it('remembers the theme and clarity and disables the slider in opaque mode', () => {
  open()
  fireEvent.click(screen.getByRole('button', { name: '深色' }))
  expect(root.dataset.theme).toBe('dark')
  const slider = screen.getByRole('slider') as HTMLInputElement
  fireEvent.change(slider, { target: { value: '75' } })
  expect(root.style.getPropertyValue('--clarity')).toBe('0.75')
  fireEvent.click(screen.getByRole('switch'))
  expect(slider.disabled).toBe(true)
  expect(root.dataset.reduceTransparency).toBe('true')
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ mode: 'dark', clarity: 75, solid: true })
  fireEvent.click(screen.getByRole('button', { name: '关闭外观设置' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '外观设置' }))
  expect(screen.getByRole('button', { name: '深色' }).getAttribute('aria-pressed')).toBe('true')
})
it('applies changes from another tab and recovers from invalid preferences', () => {
  open()
  fromOtherTab('{"mode":"dark","clarity":120}')
  expect(root.dataset.theme).toBe('dark')
  expect(root.style.getPropertyValue('--clarity')).toBe('1')
  fromOtherTab('{')
  expect(screen.getByRole('button', { name: '自动' }).getAttribute('aria-pressed')).toBe('true')
  expect(root.style.getPropertyValue('--clarity')).toBe('0.6')
})
it('stays usable when local persistence is disabled', () => {
  open()
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('storage disabled')
  })
  fireEvent.click(screen.getByRole('button', { name: '深色' }))
  expect(root.dataset.theme).toBe('dark')
})
