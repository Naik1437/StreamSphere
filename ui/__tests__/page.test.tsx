import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import Page from '../app/page'

vi.mock('next/navigation',()=>({usePathname:()=>'/discover',useRouter:()=>({push:vi.fn()})}))

afterEach(()=>{cleanup();vi.unstubAllGlobals()})
test('unauthenticated viewer sees an accessible sign-in form',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue({status:401,ok:false,json:async()=>({error:'Sign in'})}))
  render(<Page/>)
  expect(await screen.findByRole('heading',{name:'See things in a different light.'})).toBeInTheDocument()
  expect(screen.getByLabelText('Email')).toHaveAttribute('type','email')
  expect(screen.getByLabelText('Password')).toHaveAttribute('type','password')
  expect(screen.getByRole('button',{name:'Sign in'})).toBeEnabled()
})
