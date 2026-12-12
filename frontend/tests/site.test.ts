import { expect, it } from 'vitest'
import { legacyAdmin, storefrontPath } from '../src/site'

it('only links a merchant to the selected storefront, without a default shop fallback', () => {
  expect(storefrontPath('main')).toBe('/')
  expect(storefrontPath('alpine')).toBe('/shop/alpine')
  expect(storefrontPath(undefined)).toBeUndefined()
  expect(storefrontPath('')).toBeUndefined()
  expect(storefrontPath('..')).toBeUndefined()
})

it('preserves old merchant links and keeps storefront routes separate', () => {
  const route = (path: string) => legacyAdmin(new URL(path, 'https://shop.example.com'))
  expect(route('/?app=rag#/library')).toBe('/admin#/library')
  expect(route('/#/register')).toBe('/admin#/register')
  expect(route('/?app=rag')).toBe('/admin#/chat')
  for (const path of ['/', '/#/orders', '/#/signup', '/shop/main#/orders', '/admin#/orders']) {
    expect(route(path)).toBeNull()
  }
})
