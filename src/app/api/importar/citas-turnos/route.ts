import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth'
import { importarCitasTurnos } from '@/lib/citas-turnos'

// Citas por empleada desde BCO Turnos (reemplaza el reporte de Fresha): llenan fresha_citas_detalle.
// La llama el proceso diario (CRON_SECRET) o un admin. Se puede pedir otro rango con ?desde=AAAA-MM-DD&hasta=AAAA-MM-DD.
async function correr(req: NextRequest) {
  const auth = req.headers.get('authorization')
  const viaCron = !!process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`
  if (!viaCron) {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
    if (session.rol !== 'admin' && session.rol !== 'Admin') return NextResponse.json({ error: 'Prohibido' }, { status: 403 })
  }
  const p = req.nextUrl.searchParams
  const { status, body } = await importarCitasTurnos(p.get('desde'), p.get('hasta'))
  return NextResponse.json(body, { status })
}

export const POST = correr
export const GET = correr
export const maxDuration = 60
