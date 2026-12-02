import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { QueryStatus } from './page'
const base={isPending:false,isError:false,error:undefined,refetch:vi.fn()}
describe('QueryStatus',()=>{
 it('announces loading state',()=>{render(<QueryStatus query={{...base,isPending:true}} empty="No items"/>);expect(screen.getByRole('status')).toHaveTextContent('Loading')})
 it('exposes retry for errors',()=>{render(<QueryStatus query={{...base,isError:true,error:new Error('offline')}} empty="No items"/>);fireEvent.click(screen.getByRole('button',{name:'Retry'}));expect(base.refetch).toHaveBeenCalledOnce()})
 it('shows empty copy and suppresses empty state when results exist',()=>{const {rerender}=render(<QueryStatus query={{...base,data:[]}} empty="No items"/>);expect(screen.getByText('No items')).toBeVisible();rerender(<QueryStatus query={{...base,data:[{id:1}]}} empty="No items"/>);expect(screen.queryByText('No items')).toBeNull()})
})