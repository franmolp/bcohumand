import Link from 'next/link'
import type { SessionUser } from '@/types'
import { supabase } from '@/lib/supabase'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { IconCalendar, IconBell, IconAlertCircle, IconChevronRight, IconStar, IconClock, IconWall, IconTrophy, IconLayoutGrid } from '@/components/ui/Icons'
import GoogleReviewsCarousel from '@/components/GoogleReviewsCarousel'
import ListaPreciosCard from '@/components/ListaPreciosCard'
import { getPuestosDisponibles } from '@/lib/puestos'
import { getConcursoResumen } from '@/lib/concurso-google'
import { esEquipoLimpieza } from '@/lib/limpieza'
import { juegosActivos } from '@/lib/juegos'
import LimpiezaHomeCard from '@/components/LimpiezaHomeCard'
import InvitacionFijada, { type InvFijada } from '@/components/InvitacionFijada'
import { fmtFechaLarga } from '@/lib/fecha'
import { mayusFecha } from '@/lib/mayus-fecha'

const VACACIONES_DEFAULT = 14

function timeAgo(dateStr: string | null): string {
  if (!dateStr) return ''
  const diff = Date.now() - new Date(dateStr).getTime()
  const mins = Math.floor(diff / 60000)
  if (mins < 1) return 'ahora'
  if (mins < 60) return `hace ${mins}m`
  const hs = Math.floor(mins / 60)
  if (hs < 24) return `hace ${hs}h`
  const days = Math.floor(hs / 24)
  if (days === 1) return 'ayer'
  if (days < 7) return `hace ${days}d`
  return mayusFecha(new Date(dateStr).toLocaleDateString('es-AR', { day: 'numeric', month: 'short' }))
}

function getUpcomingBirthdays(
  users: { id: string; nombre: string; fecha_nacimiento: string; foto_perfil?: string | null }[],
  today: Date,
  days: number,
  excludeId: string,
) {
  const result: { nombre: string; fecha: string; dias: number; isThisWeek: boolean; foto_perfil?: string | null }[] = []
  const yr = today.getFullYear()
  const todayStr = `${yr}-${String(today.getMonth()+1).padStart(2,'0')}-${String(today.getDate()).padStart(2,'0')}`

  const dow = (today.getDay() + 6) % 7
  const wE = new Date(today); wE.setDate(today.getDate() + (6 - dow))
  const wEndStr = `${wE.getFullYear()}-${String(wE.getMonth()+1).padStart(2,'0')}-${String(wE.getDate()).padStart(2,'0')}`

  for (const u of users) {
    if (u.id === excludeId || !u.fecha_nacimiento) continue
    const mmdd = u.fecha_nacimiento.slice(5, 10)  // "MM-DD"

    for (const offset of [0, 1]) {
      const bdStr = `${yr + offset}-${mmdd}`
      const diff = Math.round(
        (new Date(`${bdStr}T12:00:00`).getTime() - new Date(`${todayStr}T12:00:00`).getTime())
        / 86400000
      )
      if (diff >= 0 && diff <= days) {
        result.push({ nombre: u.nombre, fecha: bdStr, dias: diff, isThisWeek: bdStr <= wEndStr, foto_perfil: u.foto_perfil ?? null })
        break
      }
    }
  }
  return result.sort((a, b) => a.dias - b.dias)
}

function fmtFecha(iso: string): string {
  const [, m, d] = iso.split('-')
  const meses = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic']
  return `${parseInt(d)} de ${meses[parseInt(m) - 1]}`
}

function fmtDateLabel(d: Date): string {
  const dias  = ['Domingo','Lunes','Martes','Miércoles','Jueves','Viernes','Sábado']
  const meses = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre']
  const wd  = dias[d.getDay()]
  const mon = meses[d.getMonth()]
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
  return `${cap(wd)} ${d.getDate()} de ${cap(mon)} de ${d.getFullYear()}`
}

function fmtRango(inicio: string, fin: string | null): string {
  const meses = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic']
  const [,mi,di] = inicio.split('-')
  const startStr = `${parseInt(di)} ${meses[parseInt(mi)-1]}`
  if (!fin || fin === inicio) return startStr
  const [,mf,df] = fin.split('-')
  return `${startStr} → ${parseInt(df)} ${meses[parseInt(mf)-1]}`
}

type AusRow = { tipo: string; fecha_inicio: string; subtipo_horario?: string | null; horario_anterior?: string | null; horario_nuevo?: string | null; fecha_compensacion?: string | null }
function fmtCorta(iso: string): string {
  const [, m, d] = iso.split('-')
  return `${parseInt(d)}/${parseInt(m)}`
}
function ausTipoLabel(r: AusRow) {
  if (r.tipo !== 'Cambio de horario/día') return r.tipo
  if (r.subtipo_horario === 'mismo_dia') return <><s className="text-gray-300">{r.horario_anterior ?? '?'}</s> → {r.horario_nuevo ?? '?'}</>
  return <><s className="text-gray-300">{fmtCorta(r.fecha_inicio)}</s> → {r.fecha_compensacion ? fmtCorta(r.fecha_compensacion) : ''}</>
}

function tipoColor(tipo: string): string {
  const map: Record<string, string> = {
    'Vacaciones': '#3b82f6',
    'Ausencia por Salud': '#dc2626',
    'Solicitud de Días': '#fbbf24',
    'Ausencia Injustificada': '#fb923c',
    'Cambio de Horario': '#8b5cf6',
    'Feriado/Local cerrado': '#6366f1',
  }
  return map[tipo] ?? '#6b7280'
}

// ─── Wordle Card ──────────────────────────────────────────────────────────────

function WordleCard({ tieneHoy, revelado, resuelta, posicionMes, mesNombre }: {
  tieneHoy: boolean
  revelado: boolean
  resuelta: boolean
  posicionMes: number | null
  mesNombre: string
}) {
  if (!tieneHoy) return null

  const rankingBadge = posicionMes !== null ? (
    <div className="text-right shrink-0">
      <p className="text-[10px] text-gray-400 capitalize">{mesNombre}</p>
      <p className="text-[16px] font-bold text-[var(--primary)]">{posicionMes}°</p>
    </div>
  ) : null

  if (resuelta) {
    return (
      <Link href="/dashboard/juegos" className="flex items-center gap-3 bg-white rounded-2xl border border-gray-100 shadow-sm p-4 hover:shadow-md transition-shadow">
        <div className="w-10 h-10 rounded-xl bg-green-100 flex items-center justify-center shrink-0 text-[20px]">✅</div>
        <div className="flex-1 min-w-0">
          <p className="text-[14px] font-bold text-[var(--text)]">Ya participaste hoy</p>
          <p className="text-[12px] text-gray-400">A las 00:00 tendrás una nueva palabra</p>
        </div>
        {rankingBadge}
      </Link>
    )
  }

  if (revelado) {
    return (
      <Link href="/dashboard/juegos" className="flex items-center gap-3 bg-white rounded-2xl border border-amber-100 shadow-sm p-4 hover:shadow-md transition-shadow">
        <div className="w-10 h-10 rounded-xl bg-amber-100 flex items-center justify-center shrink-0 text-[20px]">🟡</div>
        <div className="flex-1 min-w-0">
          <p className="text-[14px] font-bold text-[var(--text)]">Tenés una partida en curso</p>
          <p className="text-[12px] text-gray-400">¡Seguí intentando!</p>
        </div>
        <IconChevronRight size={14} className="text-gray-300 shrink-0" />
      </Link>
    )
  }

  return (
    <Link href="/dashboard/juegos" className="flex items-center gap-3 rounded-2xl p-4 shadow-sm hover:opacity-95 transition-opacity" style={{ background: 'var(--gradient)' }}>
      <div className="w-10 h-10 rounded-xl bg-white/20 flex items-center justify-center shrink-0">
        <IconStar size={20} className="text-white" />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-[14px] font-bold text-white">¡Jugá la palabra del día!</p>
        <p className="text-[12px] text-white/70">Adiviná la palabra oculta</p>
      </div>
      <IconChevronRight size={16} className="text-white/60 shrink-0" />
    </Link>
  )
}

const TEXTOS_RECO = [
  '¿Alguien del equipo te salvó el día, te contagió buena onda o tomó la iniciativa? Reconocela con un mensaje y hacela sentir valorada.',
  'Reconocer a alguien del equipo tarda 2 minutos y puede cambiarle el día. ¿A quién querés destacar este mes?',
  'Cada persona del equipo hace algo que vale la pena decirle. Contale a alguien lo que hace bien y por qué importa.',
]

// ─── Dashboard ────────────────────────────────────────────────────────────────

export default async function EmpleadoDashboard({ session }: { session: SessionUser }) {
  // Fecha en timezone Argentina para evitar desfase UTC
  const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' })
  const [yr, mo, dy] = todayStr.split('-').map(Number)
  const today = new Date(yr, mo - 1, dy)
  const in30 = new Date(today); in30.setDate(today.getDate() + 30)
  const in30Str = `${in30.getFullYear()}-${String(in30.getMonth()+1).padStart(2,'0')}-${String(in30.getDate()).padStart(2,'0')}`
  const hace48Str = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString()
  const nextMo = mo === 12 ? 1 : mo + 1
  const nextMoYr = mo === 12 ? yr + 1 : yr

  const showAusentes = session.rol === 'HR' || session.rol === 'Encargada'
  const esLimpieza = esEquipoLimpieza(session.equipo)
  // Período de vacaciones: 01/04/YYYY → 31/03/YYYY+1
  const periodYear = today.getMonth() >= 3 ? today.getFullYear() : today.getFullYear() - 1
  const periodStart = `${periodYear}-04-01`
  const periodLabel = `${periodYear}/${String(periodYear + 1).slice(2)}`

  // Mes actual para ranking de juegos
  const mesStart = `${yr}-${String(mo).padStart(2,'0')}-01`
  const mesEnd   = `${yr}-${String(mo).padStart(2,'0')}-${String(new Date(yr, mo, 0).getDate()).padStart(2,'0')}`
  const mesNombre = mayusFecha(today.toLocaleString('es', { month: 'long' }))
  const mesCiclo  = `${yr}-${String(mo).padStart(2,'0')}`

  const [vacRes, notifRes, usersRes, evRes, configRes, solPendRes, ausentesRes, muroRes, palabraHoyRes, partidaHoyRes, rankingMesRes, efemRes, recoRes] = await Promise.all([
    supabase
      .from('solicitudes')
      .select('dias')
      .eq('usuario_id', session.id)
      .eq('tipo', 'Vacaciones')
      .eq('estado', 'approved')
      .gte('fecha_inicio', periodStart),

    supabase
      .from('notificaciones')
      .select('id, titulo, mensaje, tipo, leida')
      .eq('usuario_id', session.id)
      .order('id', { ascending: false })
      .limit(5),

    supabase
      .from('usuarios')
      .select('id, nombre, fecha_nacimiento, foto_perfil')
      .eq('estado_cuenta', 'activo'),

    supabase
      .from('eventos_especiales')
      .select('id, titulo, emoji, fecha, todo_el_dia, hora_desde, descripcion, tipo_destinatario, valor_destinatario')
      .gte('fecha', todayStr)
      .lte('fecha', in30Str)
      .order('fecha', { ascending: true }),

    supabase
      .from('liquidacion_config')
      .select('dias_vacaciones')
      .eq('usuario_id', session.id)
      .maybeSingle(),

    supabase
      .from('solicitudes')
      .select('id, tipo, fecha_inicio, fecha_fin')
      .eq('usuario_id', session.id)
      .eq('estado', 'pending')
      .order('fecha_inicio', { ascending: true }),

    showAusentes
      ? supabase
          .from('solicitudes')
          .select('id, empleado_nombre, tipo, fecha_inicio, fecha_fin, subtipo_horario, horario_anterior, horario_nuevo, fecha_compensacion')
          .eq('estado', 'approved')
          .lte('fecha_inicio', todayStr)
      : Promise.resolve({ data: [], error: null }),

    supabase
      .from('muro_posts')
      .select('id, contenido, tipo, created_at, usuario_id')
      .gte('created_at', hace48Str)
      .order('created_at', { ascending: false })
      .limit(1),

    supabaseAdmin
      .from('juegos_palabras')
      .select('id')
      .eq('fecha', todayStr)
      .maybeSingle(),

    supabaseAdmin
      .from('juegos_partidas')
      .select('id, resuelta')
      .eq('usuario_id', session.id)
      .eq('juego', 'wordle')
      .eq('fecha', todayStr)
      .maybeSingle(),

    supabaseAdmin
      .from('juegos_partidas')
      .select('usuario_id, intentos')
      .eq('juego', 'wordle')
      .eq('resuelta', true)
      .gte('fecha', mesStart)
      .lte('fecha', mesEnd),

    supabaseAdmin
      .from('efemerides')
      .select('id, titulo, mes, dia, anio, tipo')
      .in('mes', [mo, nextMo])
      .or(`anio.is.null,anio.eq.${yr}${nextMoYr !== yr ? `,anio.eq.${nextMoYr}` : ''}`),

    // Reconocimientos del mes para card home
    supabaseAdmin.from('reconocimientos').select('id_receptor, categoria_pilar').eq('estado', 'aprobado').eq('mes_ciclo', mesCiclo),
  ])

  // Vacaciones
  const vacUsadas = (vacRes.data ?? []).reduce((s, r) => s + (r.dias ?? 0), 0)

  // Mural para card home
  const PILAR_EMOJI: Record<string, string> = { salvavidas: '🛟', buena_vibra: '☀️', iniciativa: '⚡' }
  const muralMapa: Record<string, { nombre: string; foto: string | null; pilares: string[]; total: number }> = {}
  for (const r of (recoRes.data ?? []) as { id_receptor: string; categoria_pilar: string }[]) {
    if (!muralMapa[r.id_receptor]) {
      const u = (usersRes.data ?? []).find((u: { id: string }) => u.id === r.id_receptor)
      if (!u) continue
      muralMapa[r.id_receptor] = { nombre: u.nombre, foto: (u as { foto_perfil?: string | null }).foto_perfil ?? null, pilares: [], total: 0 }
    }
    muralMapa[r.id_receptor].pilares.push(r.categoria_pilar)
    muralMapa[r.id_receptor].total++
  }
  const muralTop = Object.values(muralMapa).sort((a, b) => b.total - a.total)
  const hayRecoMes = muralTop.length > 0
  const textoReco = TEXTOS_RECO[Math.floor(Math.random() * TEXTOS_RECO.length)]
  const concurso = await getConcursoResumen(session.id)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const vacTotal  = (configRes.data as any)?.dias_vacaciones ?? VACACIONES_DEFAULT
  const vacRest   = vacTotal - vacUsadas
  const vacPct    = Math.max(0, Math.min(100, Math.round((vacRest / vacTotal) * 100)))

  // Filter eventos for this user
  const eventos = (evRes.data ?? []).filter(ev => {
    if (ev.tipo_destinatario === 'all') return true
    if (ev.tipo_destinatario === 'employee') return ev.valor_destinatario === session.id
    if (ev.tipo_destinatario === 'team') return ev.valor_destinatario === session.equipo
    if (ev.tipo_destinatario === 'role') return ev.valor_destinatario === session.rol
    return false
  })

  const proxCumple = getUpcomingBirthdays(
    (usersRes.data ?? []) as { id: string; nombre: string; fecha_nacimiento: string; foto_perfil?: string | null }[],
    today,
    30,
    session.id,
  )

  // Efemérides: convertir mes+dia a fecha y filtrar al rango de 30 días
  const efemerides = (efemRes.data ?? []).flatMap(ef => {
    const results: { id: number; titulo: string; tipo: string; fecha: string }[] = []
    for (const [m, y] of [[mo, yr], [nextMo, nextMoYr]] as [number, number][]) {
      if (ef.mes !== m) continue
      if (ef.anio !== null && ef.anio !== y) continue
      const fecha = `${y}-${String(m).padStart(2,'0')}-${String(ef.dia).padStart(2,'0')}`
      if (fecha >= todayStr && fecha <= in30Str) results.push({ id: ef.id, titulo: ef.titulo, tipo: ef.tipo, fecha })
    }
    return results
  })

  // Lista unificada de próximos eventos + cumpleaños + efemérides
  type UnifiedItem = {
    key: string
    kind: 'evento' | 'cumple' | 'efemeride'
    fecha: string
    diasHasta: number
    titulo: string
    subtitulo: string
    emoji?: string
    fotoPerfil?: string | null
    isThisWeek?: boolean
  }
  const unifiedItems: UnifiedItem[] = []

  function fmtSub(diasHasta: number, fecha: string): string {
    const fecha_ = fmtFecha(fecha)
    if (diasHasta === 0) return `Hoy · ${fecha_}`
    if (diasHasta === 1) return `Mañana · ${fecha_}`
    return `en ${diasHasta} días · ${fecha_}`
  }

  for (const ev of eventos) {
    const diasHasta = Math.floor((new Date(ev.fecha + 'T12:00:00').getTime() - new Date(todayStr + 'T12:00:00').getTime()) / 86400000)
    unifiedItems.push({ key: `ev-${ev.id}`, kind: 'evento', fecha: ev.fecha, diasHasta, titulo: ev.titulo,
      subtitulo: fmtSub(diasHasta, ev.fecha), emoji: ev.emoji ?? undefined })
  }
  for (const b of proxCumple) {
    unifiedItems.push({ key: `bd-${b.nombre}`, kind: 'cumple', fecha: b.fecha, diasHasta: b.dias, titulo: b.nombre,
      subtitulo: fmtSub(b.dias, b.fecha), fotoPerfil: b.foto_perfil, isThisWeek: b.isThisWeek })
  }
  for (const ef of efemerides) {
    const diasHasta = Math.floor((new Date(ef.fecha + 'T12:00:00').getTime() - new Date(todayStr + 'T12:00:00').getTime()) / 86400000)
    unifiedItems.push({ key: `ef-${ef.id}-${ef.fecha}`, kind: 'efemeride', fecha: ef.fecha, diasHasta, titulo: ef.titulo,
      subtitulo: fmtSub(diasHasta, ef.fecha) })
  }
  unifiedItems.sort((a, b) => a.diasHasta - b.diasHasta)

  // Mostrar las próximas 3 fechas distintas (si un día tiene varias cosas, se muestran todas esas)
  const primerasFechas = [...new Set(unifiedItems.map(i => i.fecha))].slice(0, 3)
  const itemsAMostrar = unifiedItems.filter(i => primerasFechas.includes(i.fecha))

  const TIPOS_AUSENCIA = ['Ausencia por Salud', 'Ausencia Injustificada', 'Vacaciones', 'Solicitud de Días', 'Cambio de horario/día']
  const ausentesHoyList = (ausentesRes.data ?? []).filter(r => {
    if (!TIPOS_AUSENCIA.includes(r.tipo)) return false
    const fin = r.fecha_fin || r.fecha_inicio
    return fin >= todayStr
  })

  // Juegos
  const tieneHoy  = !!palabraHoyRes.data
  const partidaHoy = partidaHoyRes.data
  const revelado  = !!partidaHoy
  const resuelta  = partidaHoy?.resuelta ?? false

  const rankMap: Record<string, number> = {}
  for (const p of rankingMesRes.data ?? []) {
    const pts = Math.max(1, 11 - (p.intentos ?? 0))
    rankMap[p.usuario_id] = (rankMap[p.usuario_id] ?? 0) + pts
  }
  const sortedRanking = Object.entries(rankMap).sort(([, a], [, b]) => b - a)
  const posicionMes = session.id in rankMap
    ? sortedRanking.findIndex(([uid]) => uid === session.id) + 1
    : null

  const notifs  = notifRes.data ?? []
  const misSOLS = solPendRes.data ?? []
  const firstName = session.nombre.split(' ')[0]
  const arHour = parseInt(new Date().toLocaleString('en-US', { timeZone: 'America/Argentina/Buenos_Aires', hour: 'numeric', hour12: false }))
  const saludoBase = `Hola ${firstName},`
  const saludoDeseo = arHour >= 5 && arHour < 12
    ? '¡Que tengas un muy buen día!'
    : arHour >= 12 && arHour < 20
    ? '¡Que tengas una linda tarde!'
    : '¡Buenas noches y buen descanso!'

  const muroPost = (muroRes.data ?? [])[0] ?? null
  const muroAutor = muroPost
    ? ((usersRes.data ?? []).find(u => u.id === muroPost.usuario_id) ?? null)
    : null

  // Puestos libres (solo equipos habilitados por el admin) — card sólo aparece si hay algo
  // disponible. getPuestosDisponibles ya devuelve todo el rango relevante (desde hoy hasta el
  // sábado de la semana que viene), así que se muestra tal cual sin recortar a una sola semana.
  const puestosResult = await getPuestosDisponibles(session.id, session.equipo)
  const puestosDisponibles = !('error' in puestosResult) ? puestosResult.puestos : []

  // Invitación fijada arriba del Inicio (solo empleadas): la más reciente que siga abierta.
  // Incluye la respuesta de esta persona para colapsar el voto una vez confirmado.
  let invFijada: InvFijada | null = null
  const { data: invRow } = await supabaseAdmin
    .from('muro_posts')
    .select('*')
    .eq('tipo', 'invitacion')
    .eq('fijada', true)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (invRow) {
    const { data: rsvpRow } = await supabaseAdmin
      .from('muro_rsvp')
      .select('asiste, restriccion')
      .eq('post_id', invRow.id)
      .eq('usuario_id', session.id)
      .maybeSingle()
    invFijada = {
      id: invRow.id,
      imagen_url: invRow.imagen_url ?? null,
      contenido: invRow.contenido ?? '',
      rsvp_limite: invRow.rsvp_limite ?? null,
      cerrado: !!invRow.cerrado,
      mi_rsvp: rsvpRow ? { asiste: rsvpRow.asiste, restriccion: rsvpRow.restriccion ?? null } : null,
    }
  }

  return (
    <div className="py-4 fade-in space-y-5">
      {/* Greeting */}
      <div>
        <div className="text-[20px] lg:text-[22px] font-bold text-[var(--text)] leading-snug">
          <p>{saludoBase}</p>
          <p>{saludoDeseo}</p>
        </div>
        <p className="text-[13px] text-[var(--text-sub)] mt-0.5">
          {fmtDateLabel(today)}
        </p>
      </div>

      {/* Invitación fijada — después del saludo, junto a las primeras cards */}
      {invFijada && <InvitacionFijada invitacion={invFijada} />}

      {/* Plan de limpieza — solo para el equipo Limpieza */}
      {esLimpieza && <LimpiezaHomeCard />}

      {/* El equipo Limpieza ve un home reducido: solo su card, Mis solicitudes y
          Próximos eventos. El resto se oculta. */}
      {!esLimpieza && (<>
      {/* Wordle del día */}
      {juegosActivos() && <WordleCard
        tieneHoy={tieneHoy}
        revelado={revelado}
        resuelta={resuelta}
        posicionMes={posicionMes}
        mesNombre={mesNombre}
      />}

      {/* Puestos libres — sólo manicura/masajes, y sólo si hay algo disponible */}
      {puestosDisponibles.length > 0 && (
        <Link href="/dashboard/espacio-trabajo"
          className="flex items-center gap-3 rounded-2xl p-4 shadow-sm hover:opacity-95 transition-opacity"
          style={{ background: 'var(--gradient)' }}>
          <div className="w-10 h-10 rounded-xl bg-white/20 flex items-center justify-center shrink-0">
            <IconLayoutGrid size={20} className="text-white" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-[14px] font-bold text-white">Sumá horas</p>
            <p className="text-[12px] text-white/70">
              {(() => {
                const total = puestosDisponibles.reduce((acc, p) => acc + p.cantidad, 0)
                const esBox = puestosDisponibles[0].tipo_recurso === 'box'
                const sustantivo = esBox ? (total === 1 ? 'box' : 'boxes') : (total === 1 ? 'mesa' : 'mesas')
                const adjetivo = total === 1 ? 'libre' : 'libres'
                const articulo = esBox ? 'el más próximo' : 'la más próxima'
                return `Hay ${total} ${sustantivo} ${adjetivo} — ${articulo}: `
              })()}
              {fmtFechaLarga(puestosDisponibles[0].fecha)}, {puestosDisponibles[0].hora_inicio}–{puestosDisponibles[0].hora_fin}
            </p>
          </div>
          <IconChevronRight size={16} className="text-white/60 shrink-0" />
        </Link>
      )}

      {/* Lista de precios vigente — link fijo a Google Drive */}
      <ListaPreciosCard />

      {/* Últimas novedades del muro — solo si hubo posts en las últimas 24hs */}
      {muroPost && muroAutor && (
        <Link href="/dashboard/muro" className="block bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden hover:shadow-md transition-shadow">
          <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
            <div className="flex items-center gap-2">
              <IconWall size={15} className="text-indigo-500" />
              <h2 className="text-[14px] font-bold text-indigo-600">Últimos posts</h2>
            </div>
            <IconChevronRight size={14} className="text-gray-300" />
          </div>
          <div className="p-4 flex items-start gap-3">
            {muroAutor.foto_perfil
              ? <img src={muroAutor.foto_perfil} alt="" className="w-9 h-9 rounded-full object-cover shrink-0" />
              : <div className="w-9 h-9 rounded-full bg-[image:var(--gradient)] flex items-center justify-center shrink-0">
                  <span className="text-[11px] font-bold text-white">
                    {muroAutor.nombre.split(' ').map((n: string) => n[0]).join('').slice(0, 2).toUpperCase()}
                  </span>
                </div>
            }
            <div className="flex-1 min-w-0">
              <p className="text-[12px] font-semibold text-gray-700 mb-0.5">{muroAutor.nombre}</p>
              <p className="text-[13px] text-gray-600 line-clamp-3 leading-snug">{muroPost.contenido}</p>
              <p className="text-[11px] text-gray-400 mt-1">{timeAgo(muroPost.created_at)}</p>
            </div>
          </div>
        </Link>
      )}

      {/* Reseñas de clientas (concurso Google) — arriba de reconocimientos */}
      {concurso.activo && (
        <Link href="/dashboard/reconocimientos?tab=resenas"
          className="block rounded-2xl shadow-sm hover:opacity-95 transition-opacity overflow-hidden"
          style={{ background: 'linear-gradient(135deg, #ec4899, #db2777)' }}>
          <div className="flex items-center gap-2.5 px-4 pt-4 pb-2">
            <div className="w-8 h-8 rounded-xl bg-white/20 flex items-center justify-center flex-shrink-0">
              <IconStar size={16} className="text-white" />
            </div>
            <p className="text-[14px] font-bold text-white flex-1">Reseñas de clientas</p>
            <IconChevronRight size={14} className="text-white/60" />
          </div>

          {concurso.top.length > 0 ? (
            <div className="grid grid-cols-3 gap-2 px-2 pt-2 pb-3">
              {concurso.top.map((e, i) => {
                const initials = e.nombre.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase()
                return (
                  <div key={e.id} className="flex flex-col items-center">
                    <div className="relative mb-2">
                      {e.foto
                        ? <img src={e.foto} alt={e.nombre} className="w-16 h-16 rounded-full object-cover ring-2 ring-white/40" />
                        : <div className="w-16 h-16 rounded-full bg-white/20 flex items-center justify-center ring-2 ring-white/40"><span className="text-[15px] font-bold text-white">{initials}</span></div>}
                      <span className="absolute -bottom-1 -right-0.5 text-[17px] leading-none">{i === 0 ? '🥇' : i === 1 ? '🥈' : '🥉'}</span>
                    </div>
                    <p className="text-[11px] text-white/90 text-center max-w-[72px] truncate leading-tight">{e.nombre.split(' ')[0]}</p>
                    <p className="text-[12px] font-bold text-white leading-tight">{e.menciones} menc.</p>
                  </div>
                )
              })}
            </div>
          ) : (
            <p className="px-4 pt-1 pb-3 text-[12px] text-white/80">Todavía nadie fue nombrado. ¡Que te nombren suma!</p>
          )}

          <div className="px-4 py-2 bg-black/10 text-[12px] text-white">
            {concurso.yo
              ? <>Vos: <span className="font-bold">{concurso.yo.menciones} {concurso.yo.menciones === 1 ? 'mención' : 'menciones'}</span> · {concurso.yo.puesto}° puesto</>
              : 'Todavía no te nombraron este mes'}
          </div>
        </Link>
      )}

      {/* Reconocimientos */}
      <Link href="/dashboard/reconocimientos"
        className="block rounded-2xl shadow-sm hover:opacity-95 transition-opacity overflow-hidden"
        style={{ background: 'linear-gradient(135deg, #eab308, #ca8a04)' }}>
        {hayRecoMes ? (
          <>
            <div className="flex items-center gap-2.5 px-4 pt-4 pb-3">
              <div className="w-8 h-8 rounded-xl bg-white/20 flex items-center justify-center flex-shrink-0">
                <IconTrophy size={16} className="text-white" />
              </div>
              <p className="text-[14px] font-bold text-white flex-1">Reconocimientos del mes</p>
              <IconChevronRight size={14} className="text-white/60" />
            </div>
            <div className="flex gap-5 px-4 pt-2 pb-4 overflow-x-auto" style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}>
              {muralTop.map(e => {
                const uniquePilares = [...new Set(e.pilares)]
                const initials = e.nombre.split(' ').map((n: string) => n[0]).join('').slice(0, 2).toUpperCase()
                return (
                  <div key={e.nombre} className="flex flex-col items-center flex-shrink-0">
                    <div className="relative mb-3">
                      {e.foto
                        ? <img src={e.foto} alt={e.nombre} className="w-12 h-12 rounded-full object-cover ring-2 ring-white/40" />
                        : <div className="w-12 h-12 rounded-full bg-white/20 flex items-center justify-center ring-2 ring-white/40">
                            <span className="text-[12px] font-bold text-white">{initials}</span>
                          </div>
                      }
                      <div className="absolute -bottom-2 left-1/2 -translate-x-1/2 flex gap-px text-[11px] leading-none">
                        {uniquePilares.map(p => <span key={p}>{PILAR_EMOJI[p]}</span>)}
                      </div>
                    </div>
                    <p className="text-[10px] text-white/90 text-center max-w-[52px] truncate leading-tight">
                      {e.nombre.split(' ')[0]}
                    </p>
                  </div>
                )
              })}
            </div>
          </>
        ) : (
          <div className="flex items-start gap-3 p-4">
            <div className="w-10 h-10 rounded-xl bg-white/20 flex items-center justify-center flex-shrink-0">
              <IconTrophy size={20} className="text-white" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-[14px] font-bold text-white">Reconocimientos del equipo</p>
              <p className="text-[12px] text-white/75 leading-relaxed mt-0.5">{textoReco}</p>
              <p className="text-[12px] font-semibold text-white/90 mt-2">Reconocer →</p>
            </div>
          </div>
        )}
      </Link>

      {/* Ausentes hoy — visible para HR y Encargada */}
      {showAusentes && (
        <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-4">
          {/* Mobile */}
          <div className="flex items-stretch gap-2 lg:hidden">
            <div className="flex flex-col items-center flex-shrink-0 w-16">
              <div className="w-8 h-8 bg-red-50 rounded-xl flex items-center justify-center mb-auto">
                <IconAlertCircle size={16} className="text-red-400" />
              </div>
              <p className="text-[28px] font-bold leading-none text-red-500 mt-2">{ausentesHoyList.length}</p>
              <p className="text-[10px] text-gray-400 mt-0.5 text-center leading-tight">Ausencias y cambios hoy</p>
            </div>
            <div className="w-px bg-gray-100 self-stretch mx-1" />
            <div className="flex-1 min-w-0 flex flex-col justify-center gap-2">
              {ausentesHoyList.length === 0
                ? <p className="text-[11px] text-gray-300 italic">Sin ausencias</p>
                : ausentesHoyList.map(r => (
                  <Link key={r.id} href="/dashboard/solicitudes" className="flex items-center justify-between gap-1 min-w-0 hover:opacity-70 transition-opacity">
                    <div className="flex items-baseline gap-1 min-w-0 flex-1">
                      <span className="text-[12px] font-semibold text-gray-800 flex-shrink-0">{r.empleado_nombre}</span>
                      <span className="text-[11px] text-gray-400 truncate">· {ausTipoLabel(r)}</span>
                    </div>
                    <span className="text-[10px] text-gray-400 flex-shrink-0 font-medium">{fmtRango(r.fecha_inicio, r.fecha_fin)}</span>
                  </Link>
                ))
              }
            </div>
          </div>
          {/* Desktop */}
          <div className="hidden lg:flex lg:flex-col">
            <div className="flex items-center justify-between mb-2.5">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 bg-red-50 rounded-lg flex items-center justify-center">
                  <IconAlertCircle size={14} className="text-red-400" />
                </div>
                <span className="text-[13px] font-semibold text-gray-600">Ausencias y cambios hoy</span>
              </div>
              <span className="text-[26px] font-bold text-red-500 leading-none">{ausentesHoyList.length}</span>
            </div>
            <div className="h-px bg-gray-100 mb-2.5" />
            <div className="flex flex-col gap-2 overflow-y-auto max-h-[120px]">
              {ausentesHoyList.length === 0
                ? <p className="text-[11px] text-gray-300 italic">Sin ausencias</p>
                : ausentesHoyList.map(r => (
                  <Link key={r.id} href="/dashboard/solicitudes"
                    className="flex items-center justify-between gap-2 min-w-0 hover:opacity-70 transition-opacity">
                    <div className="flex items-baseline gap-1 min-w-0 flex-1">
                      <span className="text-[12px] font-semibold text-gray-800 flex-shrink-0">{r.empleado_nombre}</span>
                      <span className="text-[11px] text-gray-400 truncate">· {ausTipoLabel(r)}</span>
                    </div>
                    <span className="text-[10px] text-gray-400 flex-shrink-0 font-medium">{fmtRango(r.fecha_inicio, r.fecha_fin)}</span>
                  </Link>
                ))
              }
            </div>
          </div>
        </div>
      )}
      </>)}

      <div className="grid lg:grid-cols-3 gap-4">
        {/* Left column */}
        <div className="lg:col-span-2 space-y-4">

          {/* Vacaciones */}
          {!esLimpieza && (
          <Link href="/dashboard/solicitudes" className="block bg-white rounded-2xl border border-gray-100 shadow-sm p-5 hover:shadow-md transition-shadow">
            <div className="flex items-center justify-between gap-2 mb-4">
              <div className="flex items-center gap-2">
                <IconCalendar size={16} className="text-[var(--primary)]" />
                <h2 className="text-[14px] font-bold text-[var(--primary)]">Vacaciones {periodLabel}</h2>
              </div>
              <IconChevronRight size={14} className="text-gray-300" />
            </div>
            <div className="flex items-end justify-between mb-2">
              <div>
                <span className="text-[32px] font-bold text-[var(--primary)]">{vacRest}</span>
                <span className="text-[14px] text-gray-400 ml-1">de {vacTotal} días disponibles</span>
              </div>
              {vacUsadas > 0 && (
                <span className="text-[12px] text-gray-400">{vacUsadas} usados</span>
              )}
            </div>
            {/* Progress bar */}
            <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
              <div
                className="h-full rounded-full transition-all"
                style={{
                  width: `${vacPct}%`,
                  background: vacRest > 7 ? 'var(--primary)' : vacRest > 3 ? '#f59e0b' : '#ef4444',
                }}
              />
            </div>
          </Link>
          )}

          {/* Mis solicitudes pendientes */}
          <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
            <Link href="/dashboard/solicitudes" className="flex items-center justify-between px-5 py-4 border-b border-gray-100 hover:bg-gray-50/60 transition-colors">
              <div className="flex items-center gap-2">
                <IconClock size={15} className="text-amber-500" />
                <h2 className="text-[14px] font-bold text-amber-600">Mis solicitudes pendientes</h2>
              </div>
              <div className="flex items-center gap-2">
                {misSOLS.length > 0 && <span className="text-[12px] font-bold text-amber-600">{misSOLS.length}</span>}
                <IconChevronRight size={14} className="text-gray-300" />
              </div>
            </Link>
            <div className="divide-y divide-gray-50">
              {misSOLS.length === 0 && (
                <p className="text-center text-[13px] text-gray-400 py-8">Sin solicitudes pendientes</p>
              )}
              {misSOLS.map(s => (
                <div key={s.id} className="flex items-center gap-3 px-5 py-3.5">
                  <div className="w-8 flex items-center justify-center flex-shrink-0">
                    <div className="w-2 h-2 rounded-full" style={{ backgroundColor: tipoColor(s.tipo) }} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-[13px] font-medium">{s.tipo}</p>
                    <p className="text-[11px] text-gray-400">
                      {s.fecha_inicio ? fmtFecha(s.fecha_inicio) : '—'}
                      {s.fecha_fin && s.fecha_fin !== s.fecha_inicio ? ` → ${fmtFecha(s.fecha_fin)}` : ''}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Notificaciones */}
          {!esLimpieza && notifs.length > 0 && (
            <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
              <Link href="/dashboard/notificaciones" className="flex items-center justify-between px-5 py-4 border-b border-gray-100 hover:bg-gray-50/60 transition-colors">
                <div className="flex items-center gap-2">
                  <IconBell size={15} className="text-[var(--primary)]" />
                  <h2 className="text-[14px] font-bold text-[var(--text)]">Notificaciones</h2>
                </div>
                <div className="flex items-center gap-2">
                  {notifs.some(n => !n.leida) && (
                    <span className="text-[10px] bg-red-500 text-white rounded-full px-1.5 py-0.5 font-bold">
                      {notifs.filter(n => !n.leida).length}
                    </span>
                  )}
                  <IconChevronRight size={14} className="text-gray-300" />
                </div>
              </Link>
              <div className="divide-y divide-gray-50">
                {notifs.map(n => (
                  <div key={n.id} className={`px-5 py-3.5 ${!n.leida ? 'bg-[var(--primary-light)]/30' : ''}`}>
                    <p className="text-[13px] font-semibold">{n.titulo}</p>
                    {n.mensaje && <p className="text-[12px] text-gray-500 mt-0.5 line-clamp-2">{n.mensaje}</p>}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Right column */}
        <div className="space-y-4">

          {/* Próximos eventos y cumpleaños */}
          <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
            <Link href="/dashboard/calendario" className="flex items-center justify-between px-5 py-4 border-b border-gray-100 hover:bg-gray-50/60 transition-colors">
              <div className="flex items-center gap-2">
                <IconCalendar size={15} className="text-violet-500" />
                <h2 className="text-[14px] font-bold text-violet-600">Próximos eventos y cumpleaños</h2>
              </div>
              <div className="flex items-center gap-2">
                {unifiedItems.length > 0 && <span className="text-[12px] font-bold text-violet-500">{unifiedItems.length}</span>}
                <IconChevronRight size={14} className="text-gray-300" />
              </div>
            </Link>
            <div className="divide-y divide-gray-50">
              {unifiedItems.length === 0 && (
                <p className="text-center text-[13px] text-gray-400 py-8">Sin eventos próximos</p>
              )}
              {itemsAMostrar.map(item => {
                const isCumple = item.kind === 'cumple'
                const dotColor = item.kind === 'evento' ? 'bg-violet-400' : 'bg-blue-400'
                const titulo = isCumple ? `Cumpleaños de ${item.titulo}` : item.titulo
                return (
                  <div key={item.key} className="flex items-center gap-3 px-5 py-3.5">
                    {isCumple ? (
                      item.fotoPerfil
                        ? <img src={item.fotoPerfil} alt={item.titulo} className="w-8 h-8 rounded-full object-cover flex-shrink-0" />
                        : <div className="w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 bg-[image:var(--gradient)] shadow-sm">
                            <span className="text-[10px] font-bold text-white">
                              {item.titulo.split(' ').map((n: string) => n[0]).join('').slice(0, 2)}
                            </span>
                          </div>
                    ) : (
                      <div className="w-8 flex items-center justify-center flex-shrink-0">
                        <div className={`w-2 h-2 rounded-full ${dotColor}`} />
                      </div>
                    )}
                    <div className="flex-1 min-w-0">
                      <p className="text-[13px] font-medium truncate">{titulo}</p>
                      <p className="text-[11px] text-gray-400">{item.subtitulo}</p>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>


          {/* Reseñas de Google */}
          {!esLimpieza && <GoogleReviewsCarousel verticalOffset={90} />}

        </div>
      </div>

    </div>
  )
}
