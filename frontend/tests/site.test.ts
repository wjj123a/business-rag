import { expect, it } from 'vitest'
import { legacyAdmin } from '../src/site'

it('preserves old merchant links and keeps storefront routes separate', () => {
  const route = (path: string) => legacyAdmin(new URL(path, 'https://shop.example.com'))
  expect(route('/?app=rag#/library')).toBe('/admin#/library')
  expect(route('/#/register')).toBe('/admin#/register')
  expect(route('/?app=rag')).toBe('/admin#/chat')
  for (const path of ['/', '/#/orders', '/#/signup', '/shop/main#/orders', '/admin#/orders']) {
    expect(route(path)).toBeNull()
  }
})
