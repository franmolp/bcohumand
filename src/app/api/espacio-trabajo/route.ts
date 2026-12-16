import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth'
import { supabase } from '@/lib/supabase'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { toMin, UNIR_TURNOS_HASTA_MIN } from '@/lib/gaps'
import { getHorariosEspeciales } from '@/lib/horario-especial'
import { getAusenciasOcupacion } from '@/lib/ausencias'

export const dynamic = 'force-dynamic'

function defaultCapacity(equipoNombre: string): number {
  const n = equipoNombre.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  if (n.includes('peluq')) return 4
  if (n.includes('masaj') || n.includes('depilac')) return 2
  if (n.includes('recep')) return 1
  return 8
}

export async function GET(req: NextRequest) {
  const session = await getSession()
  if (!session) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })

  const isAdmin = session.rol === 'admin' || session.rol === 'Admin'
  const isHR = session.rol === 'HR'
  const isEncargada = session.rol === 'Encargada'
  const isCompras = session.rol === 'Compras'
  if (!isAdmin && !isHR && !isEncargada && !isCompras) {
    return NextResponse.json({ error: 'Prohibido' }, { status: 403 })
  }

  const { searchParams } = new URL(req.url)
  const fechaInicio = searchParams.get('fechaInicio')
  const fechaFin = searchParams.get('fechaFin')
  if (!fechaInicio || !fechaFin) {
    return NextResponse.json({ error: 'fechaInicio y fechaFin requeridos' }, { status: 400 })
  }

  // Load config and schedules in parallel
  const [configRes, horariosRes, solicitudesRes, feriadosRes, ausencias] = await Promise.all([
    supabase.from('configuracion').select('clave, valor').in('clave', ['espacio_trabajo', 'ultima_importacion_turnos', 'ultima_importacion_fichadas']),
    supabaseAdmin
      .from('horarios_base')
      .select('usuario_id, fecha, inicio_base, fin_base')
      .gte('fecha', fechaInicio)
      .lte('fecha', fechaFin)
      .limit(5000),
    // Solicitudes de puesto ya aprobadas: se muestran como ocupación aunque Fresha
    // todavía no haya bajado el cambio, para que el puesto deje de figurar libre.
    supabaseAdmin
      .from('solicitudes_puesto')
      .select('usuario_id, equipo_nombre, fecha, hora_inicio, hora_fin')
      .eq('estado', 'approved')
      .gte('fecha', fechaInicio)
      .lte('fecha', fechaFin),
    // Feriados / Local cerrado que caen en el rango: se usan para marcar el día como
    // cerrado (sin mesas ni ocupación). Deduplicado por fecha más abajo.
    supabaseAdmin
      .from('solicitudes')
      .select('fecha_inicio, fecha_fin, motivo')
      .eq('tipo', 'Feriado/Local cerrado')
      .in('estado', ['approved', 'pending'])
      .lte('fecha_inicio', fechaFin)
      .or(`fecha_fin.gte.${fechaInicio},fecha_fin.is.null`),
    // Ausencias aprobadas (vacaciones, salud, días, injustificada): esa persona no
    // ocupa su puesto ese día, así que su turno de horarios_base no debe contarse.
    getAusenciasOcupacion(fechaInicio, fechaFin),
  ])

  // Mapa fecha (YYYY-MM-DD) → motivo del feriado, solo para las fechas del rango pedido.
  const diasCerrados: Record<string, string | null> = {}
  for (const f of (feriadosRes.data ?? []) as { fecha_inicio: string; fecha_fin: string | null; motivo: string | null }[]) {
    const ini = f.fecha_inicio < fechaInicio ? fechaInicio : f.fecha_inicio
    const fin = (f.fecha_fin ?? f.fecha_inicio)
    const finClamp = fin > fechaFin ? fechaFin : fin
    const cur = new Date(ini + 'T12:00:00Z')
    const last = new Date(finClamp + 'T12:00:00Z')
    while (cur <= last) {
      const d = cur.toISOString().slice(0, 10)
      if (!(d in diasCerrados)) diasCerrados[d] = f.motivo
      cur.setUTCDate(cur.getUTCDate() + 1)
    }
  }

  const configMap = new Map((configRes.data ?? []).map((c: { clave: string; valor: unknown }) => [c.clave, c.valor]))
  const espacioConfig = configMap.get('espacio_trabajo') as { capacidades?: Record<string, number> } | undefined
  const capacidadesOverride: Record<string, number> = espacioConfig?.capacidades ?? {}
  const ultimaImportacionData = configMap.get('ultima_importacion_turnos') as { fecha?: string } | undefined
  const ultimaImportacion = ultimaImportacionData?.fecha ?? null
  const ultimaFichadasData = configMap.get('ultima_importacion_fichadas') as { fecha?: string } | undefined
  const ultimaFichadas = ultimaFichadasData?.fecha ?? null

  const horarios = horariosRes.data ?? []
  const solicitudesAprobadas = solicitudesRes.data ?? []

  if (horarios.length === 0 && solicitudesAprobadas.length === 0) {
    return NextResponse.json({ turnos: [], ultimaImportacion, ultimaFichadas, capacidades: {}, diasCerrados, especiales: await especialesDe() })
  }

  // Two separate queries — avoid FK join which can fail silently
  const userIds = [...new Set([
    ...horarios.map((h: { usuario_id: string }) => h.usuario_id),
    ...solicitudesAprobadas.map(s => s.usuario_id as string),
  ])]

  const { data: usuarios } = await supabase
    .from('usuarios')
    .select('id, nombre, equipo_id')
    .in('id', userIds)

  const equipoIds = [...new Set(
    (usuarios ?? [])
      .map((u: { equipo_id: number | null }) => u.equipo_id)
      .filter((id): id is number => id != null)
  )]

  const { data: equipos } = equipoIds.length > 0
    ? await supabase.from('equipos').select('id, nombre').in('id', equipoIds)
    : { data: [] as { id: number; nombre: string }[] }

  const equipoMap = new Map((equipos ?? []).map((e: { id: number; nombre: string }) => [e.id, e.nombre]))

  const userMap = new Map((usuarios ?? []).map((u: { id: string; nombre: string; equipo_id: number | null }) => [
    u.id,
    {
      nombre: u.nombre,
      equipo: u.equipo_id != null ? (equipoMap.get(u.equipo_id) ?? '') : '',
    },
  ]))

  // Normalize time to HH:MM (Postgres may return HH:MM:SS)
  const normalizeTime = (t: string) => t ? t.slice(0, 5) : t

  // Build turnos list
  const turnosFresha = horarios.map((h: { usuario_id: string; fecha: string; inicio_base: string; fin_base: string }) => {
    const user = userMap.get(h.usuario_id)
    return {
      usuario_id: h.usuario_id,
      nombre: user?.nombre ?? '—',
      equipo: user?.equipo ?? '',
      fecha: h.fecha,
      inicio: normalizeTime(h.inicio_base),
      fin: normalizeTime(h.fin_base),
    }
  })

  // Solicitudes de puesto aprobadas: se ocupa el equipo/lane del recurso solicitado
  // (no el equipo real de quien pidió el puesto), para que aparezca en la sección
  // correcta de Ocupación y deje de contarse como hueco libre en Disponibles.
  // Es solo un overlay TEMPORAL: si un turno real de esa misma persona ese día ya
  // CONTIENE entero el horario pedido, se asume que BCO Turnos ya formalizó el cambio
  // y se deja de mostrar el sintético para no duplicar la mesa. OJO: tiene que
  // contenerlo entero — si la base es 13–20 y el puesto aprobado 09–14:30, la base NO
  // cubre la mañana, así que el puesto se sigue mostrando y ocupando esa mesa (si no,
  // el admin no ve que la persona trabaja la mañana y esa mesa figura libre para otra).
  const turnosRealesPorUsuarioFecha = new Map<string, { inicio: number; fin: number }[]>()
  for (const t of turnosFresha) {
    const key = `${t.usuario_id}|${t.fecha}`
    if (!turnosRealesPorUsuarioFecha.has(key)) turnosRealesPorUsuarioFecha.set(key, [])
    turnosRealesPorUsuarioFecha.get(key)!.push({ inicio: toMin(t.inicio), fin: toMin(t.fin) })
  }

  const turnosSolicitudes = solicitudesAprobadas
    .filter(s => {
      const reales = turnosRealesPorUsuarioFecha.get(`${s.usuario_id}|${s.fecha}`) ?? []
      const inicio = toMin(normalizeTime(s.hora_inicio as string))
      const fin = toMin(normalizeTime(s.hora_fin as string))
      return !reales.some(r => r.inicio <= inicio && r.fin >= fin)
    })
    .map(s => {
      const user = userMap.get(s.usuario_id as string)
      return {
        usuario_id: s.usuario_id as string,
        nombre: user?.nombre ?? '—',
        equipo: s.equipo_nombre as string,
        fecha: s.fecha as string,
        inicio: normalizeTime(s.hora_inicio as string),
        fin: normalizeTime(s.hora_fin as string),
      }
    })

  // Fusionar, por persona / día / equipo, los turnos que se pisan, se tocan o están separados
  // solo por el corte de mediodía (ej. 09–14:30 y 15–20 => doble turno 09–20) en un solo
  // bloque. Una persona ocupa UNA sola mesa aunque tenga su horario base + un doble turno
  // aprobado que se solapan (ej. base 13–20 + aprobado 09–14:30 => un bloque 09–20). Si no
  // se fusionara, aparecería en dos carriles y el equipo figuraría en sobrecupo (9/8).
  type T = { usuario_id: string; nombre: string; equipo: string; fecha: string; inicio: string; fin: string }
  const porPersona = new Map<string, T[]>()
  for (const t of [...turnosFresha, ...turnosSolicitudes] as T[]) {
    const k = `${t.usuario_id}|${t.fecha}|${t.equipo}`
    if (!porPersona.has(k)) porPersona.set(k, [])
    porPersona.get(k)!.push(t)
  }
  const turnos: T[] = []
  for (const grupo of porPersona.values()) {
    const ord = [...grupo].sort((a, b) => toMin(a.inicio) - toMin(b.inicio))
    let cur: T | null = null
    let curFin = 0
    for (const t of ord) {
      const ini = toMin(t.inicio), fin = toMin(t.fin)
      if (cur && ini <= curFin + UNIR_TURNOS_HASTA_MIN) { // doble turno con corte de mediodía: un solo bloque
        if (fin > curFin) { curFin = fin; cur.fin = t.fin }
      } else {
        cur = { ...t }
        curFin = fin
        turnos.push(cur)
      }
    }
  }

  // Quitar de la ocupación a quien tiene una ausencia aprobada ese día (pidió el día,
  // vacaciones, etc.): su mesa/box queda libre para otra. BCO Turnos puede seguir
  // mandándola agendada, así que Humand la descuenta acá con su propia aprobación.
  const turnosLibres = turnos.filter(t => !ausencias.has(`${t.usuario_id}|${t.fecha}`))

  // Build capacidades map: equipo_nombre → capacity
  const equipoNames = [...new Set(turnosLibres.map(t => t.equipo).filter(Boolean))]
  const capacidades: Record<string, number> = {}
  for (const name of equipoNames) {
    capacidades[name] = capacidadesOverride[name] ?? defaultCapacity(name)
  }

  return NextResponse.json({ turnos: turnosLibres, ultimaImportacion, ultimaFichadas, capacidades, diasCerrados, especiales: await especialesDe() })
}

// Horarios especiales del local (fecha → desde/hasta en minutos) para las mesas libres de la vista
async function especialesDe() {
  return Object.fromEntries((await getHorariosEspeciales().catch(() => [])).map(x => [x.fecha, { inicio: toMin(x.desde), fin: toMin(x.hasta) }]))
}
