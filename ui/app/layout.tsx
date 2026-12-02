import type { Metadata } from 'next'
import './style.css'
export const metadata: Metadata = { title:'StreamSphere', description:'Independent films and original motion studies.' }
export default function Layout({children}:{children:React.ReactNode}) {
  return <html lang="en"><body>{children}</body></html>
}
