import { createContext, useContext } from 'react'
import type { CartLine, Client, Selection, User } from './shop'
export type Session = {
  api: Client
  user: User | null
  cart: CartLine[]
  busy: boolean
  refresh: () => void
  refreshCommerce: () => void
  change: (variant: string, quantity: number) => Promise<void>
  checkout: (items: Selection[], fromCart: boolean) => void
  openLogin: (next?: string) => void
  signIn: (user: User, token: string) => void
  signOut: () => void
  notify: (message: string, bag?: boolean) => void
  openGuide: () => void
}
export const Context = createContext<Session | null>(null)
export const useStore = () => useContext(Context)!
