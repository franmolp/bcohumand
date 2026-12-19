import { requireAuth } from '@/lib/auth'
import JuegosClient from './client'
import { redirect } from 'next/navigation'
import { juegosActivos } from '@/lib/juegos'

export default async function JuegosPage() {
  const session = await requireAuth()
  // Desde el 31/12 el Wordle ya no está
  if (!juegosActivos()) redirect('/dashboard')
  return <JuegosClient user={session} />
}
