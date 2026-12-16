import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { limitesPorFecha } from '@/lib/horario-especial'
import { tipoRecurso, defaultCapacity, findGapsForDay, ocupacionDelDia, decomponerGap, minGapParaEquipo } from '@/lib/gaps'
import { getEquiposHabilitadosPuestos, getPuestosDisponibles } from '@/lib/puestos'
import { getAusenciasOcupacion } from '@/lib/ausencias'
import { crearNotificaciones, getUserIdsByEquipo } from '@/lib/notificaciones'

function addDays(date: string, n: number): string {
  const d = new Date(date + 'T12:00:00Z')
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

function puedeAprobar(rol: string): boolean {
  return rol === 'admin' || rol === 'Admin' || rol === 'Encargada'
}

// Por cada equipo habilitado por el admin, si hay puestos libres para la semana que viene
// (lunes a sábado), avisa solo a quienes pueden pedir alguno. Si no hay nada, no manda nada.
async function enviarAvisoSemanal() {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' })
  const dow = new Date(today + 'T12:00:00Z').getUTCDay() // 0=Dom..6=Sáb
  const diasHastaLunes = (8 - dow) % 7
  const lunes = addDays(today, diasHastaLunes)
  const sabado = addDays(lunes, 5)

  const [{ data: equipos }, habilitados, ausencias] = await Promise.all([
    supabaseAdmin.from('equipos').select('id, nombre'),
    getEquiposHabilitadosPuestos(),
    // Ausencias aprobadas de la semana: su turno no cuenta como ocupación.
    getAusenciasOcupacion(lunes, sabado),
  ])
  const elegibles = (equipos ?? []).filter(e => habilitados.includes(e.id))

  const { data: configData } = await supabaseAdmin.from('configuracion').select('valor').eq('clave', 'espacio_trabajo').single()
  const capacidadesOverride = (configData?.valor as { capacidades?: Record<string, number> } | null)?.capacidades ?? {}

  const resultados: { equipo: string; huecos: number; notificados: number }[] = []

  for (const equipo of elegibles) {
    const tipo = tipoRecurso(equipo.nombre) ?? 'mesa'
    const capacity = capacidadesOverride[equipo.nombre] ?? defaultCapacity(equipo.nombre)

    const { data: miembros } = await supabaseAdmin.from('usuarios').select('id').eq('equipo_id', equipo.id).eq('estado_cuenta', 'activo')
    const miembroIds = (miembros ?? []).map(u => u.id as string)
    if (miembroIds.length === 0) continue

    const [horariosRes, solicitudesRes] = await Promise.all([
      supabaseAdmin.from('horarios_base').select('usuario_id, fecha, inicio_base, fin_base')
        .in('usuario_id', miembroIds).gte('fecha', lunes).lte('fecha', sabado),
      supabaseAdmin.from('solicitudes_puesto').select('fecha, usuario_id, hora_inicio, hora_fin')
        .eq('equipo_id', equipo.id).eq('estado', 'approved').gte('fecha', lunes).lte('fecha', sabado),
    ])

    const normalizeTime = (t: string) => (t ? t.slice(0, 5) : t)
    const turnosPorFecha = new Map<string, { usuario_id: string; inicio: string; fin: string }[]>()
    for (const h of (horariosRes.data ?? [])) {
      const f = h.fecha as string
      if (ausencias.has(`${h.usuario_id}|${f}`)) continue // ausente ese día: no ocupa
      if (!turnosPorFecha.has(f)) turnosPorFecha.set(f, [])
      turnosPorFecha.get(f)!.push({ usuario_id: h.usuario_id as string, inicio: normalizeTime(h.inicio_base as string), fin: normalizeTime(h.fin_base as string) })
    }

    const aprobadosPorFecha = new Map<string, { usuario_id: string; inicio: string; fin: string }[]>()
    for (const s of (solicitudesRes.data ?? [])) {
      const f = s.fecha as string
      if (!aprobadosPorFecha.has(f)) aprobadosPorFecha.set(f, [])
      aprobadosPorFecha.get(f)!.push({ usuario_id: s.usuario_id as string, inicio: (s.hora_inicio as string).slice(0, 5), fin: (s.hora_fin as string).slice(0, 5) })
    }

    let huecosTotal = 0
    const minGap = minGapParaEquipo(equipo.nombre)
    const especiales = await limitesPorFecha()

    for (const [fecha, shiftsDia] of turnosPorFecha.entries()) {
      // Sobre la ocupación real (turnos base + puestos aprobados, unidos por persona)
      const gapsLibres = findGapsForDay(ocupacionDelDia(shiftsDia, aprobadosPorFecha.get(fecha) ?? []), capacity, minGap, especiales.get(fecha))
      for (const gap of gapsLibres) {
        huecosTotal += decomponerGap(gap, tipo, minGap).length
      }
    }

    // Días de la semana sin ningún turno cargado no generan huecos (sin datos, no se avisa por error)
    if (huecosTotal === 0) { resultados.push({ equipo: equipo.nombre, huecos: 0, notificados: 0 }); continue }

    // Solo a quien de verdad puede pedir algo esa semana (mismo cálculo que su pantalla: sin pisarse con su turno,
    // huecos cortos solo si están pegados a su turno, sin lo que ya pidió)
    const todos = await getUserIdsByEquipo(equipo.nombre)
    const destinatarios: string[] = []
    for (const id of todos) {
      const r = await getPuestosDisponibles(id, equipo.nombre).catch(() => null)
      if (r && 'puestos' in r && r.puestos.some(p => p.fecha >= lunes && p.fecha <= sabado && p.mi_solicitud === 'none')) destinatarios.push(id)
    }
    if (destinatarios.length > 0) {
      await crearNotificaciones(destinatarios, {
        titulo: 'Hay turnos vacantes para esta semana',
        mensaje: 'Hace click acá y solicitalos para sumar horas.',
        tipo: 'puestos_disponibles_semana',
        url: '/dashboard/espacio-trabajo',
      }).catch(() => {})
    }

    resultados.push({ equipo: equipo.nombre, huecos: huecosTotal, notificados: destinatarios.length })
  }

  return { ok: true, semana: { lunes, sabado }, resultados }
}

// Cron automático (Vercel cron, sábados)
export async function GET(req: NextRequest) {
  const secret = req.nextUrl.searchParams.get('secret')
  const authHeader = req.headers.get('authorization')
  const bearerSecret = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null
  if (secret !== process.env.CRON_SECRET && bearerSecret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  }

  const result = await enviarAvisoSemanal()
  return NextResponse.json(result)
}

// Trigger manual desde el panel de Ajustes (Admin/Encargada)
export async function POST() {
  const session = await getSession()
  if (!session) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  if (!puedeAprobar(session.rol)) return NextResponse.json({ error: 'Prohibido' }, { status: 403 })

  const result = await enviarAvisoSemanal()
  return NextResponse.json(result)
}
