'use client'

import { useState, useEffect, useMemo, useCallback } from 'react'
import type { SessionUser } from '@/types'
import { Spinner } from '@/components/ui'
import { IconLayoutGrid, IconChevronLeft, IconChevronRight, IconClock, IconLock } from '@/components/ui/Icons'
import Aprobaciones from './Aprobaciones'

// ── Types ────────────────────────────────────────────────────────────────────
interface Turno {
  usuario_id: string
  nombre: string
  equipo: string
  fecha: string
  inicio: string
  fin: string
}

interface ApiResponse {
  turnos: Turno[]
  ultimaImportacion: string | null
  capacidades: Record<string, number>
  diasCerrados?: Record<string, string | null>
  especiales?: Record<string, Lim>
}
type Lim = { inicio: number; fin: number }

// ── ISO week helpers ──────────────────────────────────────────────────────────
function isoWeekOf(dateStr: string): { year: number; week: number } {
  const d = new Date(dateStr + 'T12:00:00')
  const dow = d.getDay() || 7
  const thu = new Date(d)
  thu.setDate(d.getDate() + (4 - dow))
  const yearStart = new Date(thu.getFullYear(), 0, 1)
  const week = Math.ceil(((thu.getTime() - yearStart.getTime()) / 86400000 + 1) / 7)
  return { year: thu.getFullYear(), week }
}

function isoWeeksInYear(year: number): number {
  const d = new Date(year, 11, 28)
  const dow = d.getDay() || 7
  const thu = new Date(d)
  thu.setDate(d.getDate() + (4 - dow))
  const yearStart = new Date(thu.getFullYear(), 0, 1)
  return Math.ceil(((thu.getTime() - yearStart.getTime()) / 86400000 + 1) / 7)
}

function getWeekDates(year: number, week: number): string[] {
  const jan4 = new Date(year, 0, 4)
  const dow = jan4.getDay() || 7
  const mon = new Date(year, 0, jan4.getDate() - dow + 1 + (week - 1) * 7)
  return Array.from({ length: 6 }, (_, i) => {
    const d = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + i)
    return d.toLocaleDateString('sv')
  })
}

// ── Gantt helpers ─────────────────────────────────────────────────────────────
const GANTT_START = 9 * 60
const GANTT_END = 20 * 60
const GANTT_SPAN = GANTT_END - GANTT_START
const HOURS = Array.from({ length: 12 }, (_, i) => 9 + i)

function toMin(t: string): number {
  const [h, m] = t.split(':').map(Number)
  return h * 60 + (m || 0)
}
function startPct(t: string) {
  return Math.max(0, (toMin(t) - GANTT_START) / GANTT_SPAN * 100)
}
function widthPct(inicio: string, fin: string) {
  const s = Math.max(GANTT_START, toMin(inicio))
  const e = Math.min(GANTT_END, toMin(fin))
  return Math.max(0.5, (e - s) / GANTT_SPAN * 100)
}

function assignLanes(shifts: Turno[]): (Turno & { lane: number })[] {
  const sorted = [...shifts].sort((a, b) => a.inicio.localeCompare(b.inicio))
  const laneEndMins: number[] = []
  return sorted.map(s => {
    const startM = toMin(s.inicio)
    // Best-fit: entre las mesas libres, elegir la que se desocupó más tarde (la que
    // recién quedó libre), para apilar turnos contiguos en la misma mesa y dejar los
    // bloques libres grandes intactos (ofrecibles como turno completo o libres), en
    // vez de partirlos en pedacitos. Misma cantidad de mesas; solo cambia a cuál va.
    let lane = -1
    let mejorEnd = -1
    for (let i = 0; i < laneEndMins.length; i++) {
      if (laneEndMins[i] <= startM && laneEndMins[i] > mejorEnd) { mejorEnd = laneEndMins[i]; lane = i }
    }
    if (lane === -1) lane = laneEndMins.length
    laneEndMins[lane] = toMin(s.fin)
    return { ...s, lane }
  })
}

function peakConcurrent(shifts: Turno[]): number {
  if (!shifts.length) return 0
  return Math.max(...assignLanes(shifts).map(s => s.lane)) + 1
}

// ── Available slots (huecos ≥ 3h — masajistas/depiladoras, ≥ 1h) ────────────
const MIN_GAP = 3 * 60
const MIN_GAP_MASAJES = 60

function minGapDe(equipo: string): number {
  return isMasajistaODepiladora(equipo) ? MIN_GAP_MASAJES : MIN_GAP
}

function minToStr(m: number): string {
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

// Tramos de [start, end] donde la ocupación real (turnos solapados) es MENOR a la
// capacidad: ahí sí hay mesa/box libre. Evita ofrecer un hueco "fantasma" cuando un
// turno quedó sobrecargado (ej. 9 personas en 8 mesas: el carril extra deja ocioso
// medio día aunque ese medio día en realidad está lleno).
function tramosConCupo(intervalos: { inicio: number; fin: number }[], capacity: number, start: number, end: number): { start: number; end: number }[] {
  const puntos = new Set<number>([start, end])
  for (const iv of intervalos) {
    if (iv.inicio > start && iv.inicio < end) puntos.add(iv.inicio)
    if (iv.fin > start && iv.fin < end) puntos.add(iv.fin)
  }
  const orden = [...puntos].sort((a, b) => a - b)
  const tramos: { start: number; end: number }[] = []
  for (let i = 0; i < orden.length - 1; i++) {
    const a = orden[i], b = orden[i + 1]
    const medio = (a + b) / 2
    const ocup = intervalos.filter(iv => iv.inicio <= medio && iv.fin > medio).length
    if (ocup < capacity) {
      const ultimo = tramos[tramos.length - 1]
      if (ultimo && ultimo.end === a) ultimo.end = b
      else tramos.push({ start: a, end: b })
    }
  }
  return tramos
}

function findGaps(shifts: Turno[], capacity: number, minGap: number = MIN_GAP, lim?: Lim): { lane: number; gaps: { start: number; end: number }[] }[] {
  // Horario especial del local ese día (ej. 24/12 hasta las 18:00)
  const INI = lim?.inicio ?? GANTT_START, FIN = lim?.fin ?? GANTT_END
  const withLanes = assignLanes(shifts)
  const usedLanes = withLanes.length > 0 ? Math.max(...withLanes.map(t => t.lane)) + 1 : 0
  const totalLanes = Math.max(capacity > 0 ? capacity : 0, usedLanes)

  const conCupo = capacity > 0
    ? tramosConCupo(shifts.map(s => ({ inicio: toMin(s.inicio), fin: toMin(s.fin) })), capacity, INI, FIN)
    : null

  const result: { lane: number; gaps: { start: number; end: number }[] }[] = []

  for (let lane = 0; lane < totalLanes; lane++) {
    const laneShifts = withLanes
      .filter(t => t.lane === lane)
      .sort((a, b) => toMin(a.inicio) - toMin(b.inicio))

    const crudos: { start: number; end: number }[] = []
    let cursor = INI

    for (const shift of laneShifts) {
      const s = Math.min(toMin(shift.inicio), FIN)
      const e = toMin(shift.fin)
      if (s - cursor >= minGap) crudos.push({ start: cursor, end: s })
      cursor = Math.max(cursor, e)
    }
    if (FIN - cursor >= minGap) crudos.push({ start: cursor, end: FIN })

    // Recorta cada hueco a los tramos con cupo real (si hay capacidad definida).
    const gaps: { start: number; end: number }[] = []
    for (const g of crudos) {
      if (!conCupo) { gaps.push(g); continue }
      for (const t of conCupo) {
        const s = Math.max(g.start, t.start)
        const e = Math.min(g.end, t.end)
        if (e - s >= minGap) gaps.push({ start: s, end: e })
      }
    }

    if (gaps.length > 0) result.push({ lane, gaps })
  }

  return result
}

// ── Colors ────────────────────────────────────────────────────────────────────
const PALETTE = [
  '#6366F1','#EC4899','#8B5CF6','#14B8A6','#F59E0B',
  '#EF4444','#3B82F6','#10B981','#F97316','#06B6D4',
  '#84CC16','#7C3AED','#0EA5E9','#D946EF','#A78BFA',
  '#F43F5E','#64748B','#22C55E','#2DD4BF','#FBBF24',
]
function empColor(userId: string): string {
  let h = 0
  for (let i = 0; i < userId.length; i++) h = ((h << 5) - h + userId.charCodeAt(i)) | 0
  return PALETTE[Math.abs(h) % PALETTE.length]
}

// ── Relative time ─────────────────────────────────────────────────────────────
function relTime(iso: string): string {
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000)
  if (mins < 60) return `hace ${mins} min`
  const hs = Math.floor(mins / 60)
  if (hs < 24) return `hace ${hs}h`
  const ds = Math.floor(hs / 24)
  return ds === 1 ? 'ayer' : `hace ${ds} días`
}

// ── Labels ────────────────────────────────────────────────────────────────────
const DIAS_CORTO = ['Dom','Lun','Mar','Mié','Jue','Vie','Sáb']
const MESES_CORTO = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic']

function dayLabel(dateStr: string) {
  const d = new Date(dateStr + 'T12:00:00')
  return { dia: DIAS_CORTO[d.getDay()], num: d.getDate(), mes: MESES_CORTO[d.getMonth()] }
}

function weekLabel(week: number, dates: string[]): string {
  if (!dates.length) return `Semana ${week}`
  const d0 = new Date(dates[0] + 'T12:00:00')
  const d5 = new Date(dates[5] + 'T12:00:00')
  const m0 = MESES_CORTO[d0.getMonth()], m5 = MESES_CORTO[d5.getMonth()]
  const y0 = d0.getFullYear(), y5 = d5.getFullYear()
  const range = m0 === m5 && y0 === y5
    ? `${d0.getDate()}–${d5.getDate()} ${m0} ${y0}`
    : y0 === y5 ? `${d0.getDate()} ${m0} – ${d5.getDate()} ${m5} ${y0}`
    : `${d0.getDate()} ${m0} ${y0} – ${d5.getDate()} ${m5} ${y5}`
  return `S${week} · ${range}`
}

function isRecepcion(equipo: string): boolean {
  return equipo.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').includes('recep')
}

function isPeluqueria(equipo: string): boolean {
  return equipo.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').includes('peluq')
}

function isMasajistaODepiladora(equipo: string): boolean {
  const n = equipo.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  return n.includes('masaj') || n.includes('depilac')
}

function isManicura(equipo: string): boolean {
  return !isRecepcion(equipo) && !isPeluqueria(equipo) && !isMasajistaODepiladora(equipo)
}

// ── Lane label per section ─────────────────────────────────────────────────────
function laneLabel(equipo: string, lane: number): string {
  const n = equipo.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  if (n.includes('peluq')) return `Est ${lane + 1}`
  if (n.includes('masaj') || n.includes('depilac')) return `Box ${lane + 1}`
  return `Man ${lane + 1}`
}

// ── Gantt section ─────────────────────────────────────────────────────────────
const LABEL_W = 68
const ROW_H = 36
const GANTT_MIN_W = 560

function GanttSection({ equipo, capacity, shifts, selectedDate }: {
  equipo: string
  capacity: number
  shifts: Turno[]
  selectedDate: string
}) {
  const dayShifts = shifts.filter(t => t.fecha === selectedDate)
  const withLanes = useMemo(() => assignLanes(dayShifts), [dayShifts])  // eslint-disable-line react-hooks/exhaustive-deps
  const peak = withLanes.length > 0 ? Math.max(...withLanes.map(t => t.lane)) + 1 : 0
  const displayLanes = Math.max(capacity > 0 ? capacity : peak, peak)
  const isOver = capacity > 0 && peak > capacity
  const isFull = capacity > 0 && peak === capacity

  const badgeClass = isOver
    ? 'bg-red-100 text-red-600 border border-red-200'
    : isFull
    ? 'bg-amber-100 text-amber-700 border border-amber-200'
    : peak > 0 ? 'bg-gray-100 text-gray-500' : 'bg-gray-50 text-gray-400'

  return (
    <div className="bg-white rounded-2xl border border-[var(--border)] overflow-hidden">
      <div className="px-4 py-2.5 border-b border-gray-100 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-[var(--text)]">{equipo}</h3>
        {capacity > 0 && (
          <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${badgeClass}`}>
            {peak}/{capacity}{isOver ? ' ⚠' : ''}
          </span>
        )}
      </div>

      <div className="overflow-x-auto">
        <div style={{ minWidth: LABEL_W + GANTT_MIN_W }}>
          {/* Time axis */}
          <div className="flex border-b border-gray-100">
            <div style={{ width: LABEL_W, flexShrink: 0, position: 'sticky', left: 0, zIndex: 10, background: '#F9FAFB' }} />
            <div className="flex-1 relative bg-gray-50/60" style={{ minWidth: GANTT_MIN_W, height: 22 }}>
              {HOURS.map(h => (
                <div key={h}
                  className="absolute top-0 bottom-0 border-l border-gray-200 flex items-end"
                  style={{ left: `${(h * 60 - GANTT_START) / GANTT_SPAN * 100}%` }}>
                  <span className="text-[10px] text-gray-400 pl-1 pb-1">{h}h</span>
                </div>
              ))}
            </div>
          </div>

          {/* Lanes */}
          {dayShifts.length === 0 ? (
            <div className="py-5 text-center text-sm text-[var(--text-muted)]">Sin turnos</div>
          ) : (
            Array.from({ length: displayLanes }, (_, lane) => {
              const laneShifts = withLanes.filter(t => t.lane === lane)
              const isOverflow = capacity > 0 && lane >= capacity
              return (
                <div key={lane}
                  className={`flex border-t border-gray-50 ${isOverflow ? 'bg-red-50/40' : ''}`}
                  style={{ height: ROW_H }}>
                  <div style={{
                    width: LABEL_W,
                    flexShrink: 0,
                    position: 'sticky',
                    left: 0,
                    zIndex: 10,
                    background: isOverflow ? '#FEF2F2' : '#FFFFFF',
                  }}
                    className={`flex items-center px-2 text-[11px] font-medium border-r border-gray-100 ${
                      isOverflow ? 'text-red-400' : 'text-gray-400'
                    }`}>
                    {laneLabel(equipo, lane)}
                  </div>
                  <div className="flex-1 relative" style={{ minWidth: GANTT_MIN_W }}>
                    {HOURS.map(h => (
                      <div key={h}
                        className="absolute top-0 bottom-0 border-l border-gray-50"
                        style={{ left: `${(h * 60 - GANTT_START) / GANTT_SPAN * 100}%` }} />
                    ))}
                    {laneShifts.map(shift => (
                      <div key={`${shift.usuario_id}-${shift.inicio}-${shift.fin}`}
                        className="absolute top-1.5 bottom-1.5 rounded-lg flex items-center px-2 overflow-hidden cursor-default"
                        style={{
                          left: `${startPct(shift.inicio)}%`,
                          width: `${widthPct(shift.inicio, shift.fin)}%`,
                          backgroundColor: empColor(shift.usuario_id),
                        }}
                        title={`${shift.nombre} · ${shift.inicio}–${shift.fin}`}>
                        <span className="text-white text-[11px] font-semibold truncate leading-none">
                          {shift.nombre} | {shift.inicio}–{shift.fin}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}

// ── Available slots section ───────────────────────────────────────────────────
function AvailableSection({ equipo, capacity, shifts, selectedDate, lim }: {
  lim?: Lim
  equipo: string
  capacity: number
  shifts: Turno[]
  selectedDate: string
}) {
  const dayShifts = shifts.filter(t => t.fecha === selectedDate)
  const laneGaps = findGaps(dayShifts, capacity, minGapDe(equipo), lim)

  if (laneGaps.length === 0) return null

  return (
    <div className="bg-white rounded-2xl border border-[var(--border)] p-4">
      <h3 className="text-sm font-semibold text-[var(--text)] mb-3">{equipo}</h3>
      <div className="space-y-2.5">
        {laneGaps.map(({ lane, gaps }) => (
          <div key={lane} className="flex items-start gap-3">
            <span className="text-[11px] font-medium text-gray-400 pt-1 flex-shrink-0" style={{ width: LABEL_W - 8 }}>
              {laneLabel(equipo, lane)}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {gaps.map((g, i) => (
                <span key={i} className="text-xs bg-emerald-50 text-emerald-700 border border-emerald-100 rounded-lg px-2.5 py-1 font-medium">
                  {minToStr(g.start)} – {minToStr(g.end)}
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

// ── Week day chips (6 fixed chips for loaded week) ───────────────────────────
function WeekDayChips({ dates, selectedDate, todayStr, onSelect, turnos, capacidades, diasCerrados = {}, soloManicuras = false, especiales = {} }: {
  especiales?: Record<string, Lim>
  dates: string[]
  selectedDate: string
  todayStr: string
  onSelect: (date: string) => void
  turnos: Turno[]
  capacidades: Record<string, number>
  diasCerrados?: Record<string, string | null>
  soloManicuras?: boolean
}) {
  return (
    <div className="space-y-2">
      <div className="flex gap-1.5">
        {dates.map(date => {
          const { dia, num } = dayLabel(date)
          const isSelected = date === selectedDate
          const isToday = date === todayStr

          const dayTurnos = turnos.filter(t => t.fecha === date)
          const isClosed = date in diasCerrados
          const equipos = [...new Set(dayTurnos.map(t => t.equipo).filter(Boolean))]
            .filter(e => !isRecepcion(e) && !isPeluqueria(e))
            .filter(e => !soloManicuras || isManicura(e))
          let dotColor = '', dotPing = false
          if (!isClosed && equipos.some(eq => dayTurnos.some(t => t.equipo === eq))) {
            let isExcedido = false, isLibre = false
            for (const eq of equipos) {
              const cap = capacidades[eq] ?? 8
              const eqShifts = dayTurnos.filter(t => t.equipo === eq)
              if (!eqShifts.length) continue
              if (peakConcurrent(eqShifts) > cap) isExcedido = true
              if (findGaps(eqShifts, cap, minGapDe(eq), especiales[date]).length > 0) isLibre = true
            }
            dotColor = isExcedido ? 'bg-red-500' : isLibre ? 'bg-emerald-400' : 'bg-red-400'
            dotPing = isExcedido
          }

          return (
            <button
              key={date}
              onClick={() => onSelect(date)}
              className={`flex-1 flex flex-col items-center py-2 rounded-xl border transition-all cursor-pointer ${
                isSelected
                  ? 'border-[var(--primary)] bg-[var(--primary-light)]/60'
                  : 'border-[var(--border)] bg-white hover:border-[var(--primary)]/40 hover:bg-gray-50'
              }`}
              style={{ gap: 2 }}>
              <span className={`text-[10px] font-medium uppercase tracking-wide ${
                isSelected ? 'text-[var(--primary)]' : 'text-[var(--text-muted)]'
              }`}>
                {dia}
              </span>
              <div className={`w-6 h-6 flex items-center justify-center rounded-full ${
                isToday && isSelected ? 'bg-[var(--primary)]' :
                isToday ? 'border-2 border-[var(--primary)]' : ''
              }`}>
                <span className={`text-[13px] font-bold leading-none ${
                  isToday && isSelected ? 'text-white' :
                  isSelected ? 'text-[var(--primary)]' :
                  isToday ? 'text-[var(--primary)]' : ''
                }`}>
                  {num}
                </span>
              </div>
              <div className="h-2 flex items-center justify-center relative">
                {isClosed ? (
                  <IconLock size={11} className="text-[var(--text-muted)]" />
                ) : (
                  <>
                    {dotColor && dotPing && (
                      <span className={`absolute w-2 h-2 rounded-full ${dotColor} opacity-75 animate-ping`} />
                    )}
                    {dotColor && <span className={`w-1.5 h-1.5 rounded-full ${dotColor} relative`} />}
                  </>
                )}
              </div>
            </button>
          )
        })}
      </div>

      {/* Legend */}
      <div className="flex items-center gap-3 px-0.5">
        <span className="flex items-center gap-1 text-[10px] text-gray-400">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 inline-block" />Lugares libres
        </span>
        <span className="flex items-center gap-1 text-[10px] text-gray-400">
          <span className="w-1.5 h-1.5 rounded-full bg-red-400 inline-block" />Todo lleno
        </span>
        <span className="flex items-center gap-1 text-[10px] text-gray-400 relative">
          <span className="w-1.5 h-1.5 rounded-full bg-red-500 inline-block animate-ping opacity-75 absolute" />
          <span className="w-1.5 h-1.5 rounded-full bg-red-500 inline-block relative" />Excedido
        </span>
      </div>
    </div>
  )
}

// ── Section ordering ──────────────────────────────────────────────────────────
function sectionOrder(equipoNombre: string): number {
  const n = equipoNombre.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  if (n.includes('peluq')) return 2
  if (n.includes('masaj') || n.includes('depilac')) return 1
  return 0
}

// ── Main ──────────────────────────────────────────────────────────────────────
export default function EspacioTrabajoClient({ user, isAdminOrEncargada }: { user: SessionUser; isAdminOrEncargada: boolean }) {
  const todayStr = new Date().toLocaleDateString('sv')
  const initIso = isoWeekOf(todayStr)

  const isCompras = user.rol === 'Compras'

  const [weekYear, setWeekYear] = useState(initIso.year)
  const [weekNum, setWeekNum] = useState(initIso.week)
  const [selectedDate, setSelectedDate] = useState(todayStr)
  const [tab, setTab] = useState<'ocupacion' | 'disponibles' | 'aprobaciones'>('ocupacion')
  const [apiData, setApiData] = useState<ApiResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Si vino desde una notificación (?tab=aprobaciones), abrir directo esa pestaña
  useEffect(() => {
    if (isAdminOrEncargada && new URLSearchParams(window.location.search).get('tab') === 'aprobaciones') {
      setTab('aprobaciones')
    }
  }, [isAdminOrEncargada])

  // Puntito en la pestaña "Aprobaciones" cuando hay solicitudes de puesto sin resolver
  const [pendingAprobaciones, setPendingAprobaciones] = useState(0)
  useEffect(() => {
    if (!isAdminOrEncargada) return
    fetch('/api/puestos-disponibles/aprobaciones?estado=pending')
      .then(r => r.json())
      .then(d => setPendingAprobaciones(Array.isArray(d) ? d.length : 0))
      .catch(() => {})
  }, [isAdminOrEncargada, tab])

  // Loaded week's dates
  const dates = useMemo(() => getWeekDates(weekYear, weekNum), [weekYear, weekNum])

  const cargarApiData = useCallback(() => {
    setLoading(true); setError(null)
    fetch(`/api/espacio-trabajo?fechaInicio=${dates[0]}&fechaFin=${dates[5]}`)
      .then(r => r.json())
      .then(d => { setApiData(d); setLoading(false) })
      .catch(() => { setError('No se pudieron cargar los datos'); setLoading(false) })
  }, [dates])

  useEffect(() => { cargarApiData() }, [cargarApiData])

  function prevWeek() {
    let w = weekNum - 1, y = weekYear
    if (w < 1) { y--; w = isoWeeksInYear(y) }
    const newDates = getWeekDates(y, w)
    setWeekYear(y); setWeekNum(w)
    setSelectedDate(newDates.includes(todayStr) ? todayStr : newDates[0])
  }
  function nextWeek() {
    let w = weekNum + 1, y = weekYear
    if (w > isoWeeksInYear(y)) { y++; w = 1 }
    const newDates = getWeekDates(y, w)
    setWeekYear(y); setWeekNum(w)
    setSelectedDate(newDates.includes(todayStr) ? todayStr : newDates[0])
  }

  const groups = useMemo(() => {
    if (!apiData) return []
    const equipoNames = [...new Set(apiData.turnos.map(t => t.equipo).filter(Boolean))]
      .filter(e => !isRecepcion(e))
      .filter(e => !isCompras || isManicura(e))
    return equipoNames
      .sort((a, b) => sectionOrder(a) - sectionOrder(b) || a.localeCompare(b, 'es'))
  }, [apiData, isCompras])

  const hasAvailable = useMemo(() => {
    if (!apiData) return false
    return groups.some(eq => {
      const dayShifts = apiData.turnos.filter(t => t.equipo === eq && t.fecha === selectedDate)
      return findGaps(dayShifts, apiData.capacidades[eq] ?? 8, minGapDe(eq), apiData.especiales?.[selectedDate]).length > 0
    })
  }, [apiData, groups, selectedDate])

  // Día cerrado (feriado / local cerrado): no se muestran mesas ni ocupación.
  const cerrado = !!apiData?.diasCerrados && selectedDate in apiData.diasCerrados
  const motivoCierre = cerrado ? apiData!.diasCerrados![selectedDate] : null

  return (
    <div className="py-4 space-y-4">
      {/* Header */}
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-[image:var(--gradient)] flex items-center justify-center flex-shrink-0 shadow-sm">
            <IconLayoutGrid size={17} className="text-white" />
          </div>
          <div>
            <h1 className="text-[17px] font-bold text-[var(--text)] leading-tight">Espacio de trabajo</h1>
            {apiData?.ultimaImportacion && (
              <p className="text-[11px] text-[var(--text-muted)] flex items-center gap-1 mt-0.5">
                <IconClock size={11} />
                Actualizado {relTime(apiData.ultimaImportacion)}
              </p>
            )}
          </div>
        </div>
        {apiData && !apiData.ultimaImportacion && (
          <span className="text-xs text-amber-600 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-lg">
            Importación de Fresha pendiente
          </span>
        )}
      </div>

      {/* Week nav (keeps broad navigation for beyond the strip window) */}
      <div className="flex items-center gap-2">
        <button onClick={prevWeek}
          className="w-8 h-8 rounded-lg border border-[var(--border)] bg-white flex items-center justify-center hover:bg-gray-50 transition-colors cursor-pointer">
          <IconChevronLeft size={16} className="text-[var(--text-sub)]" />
        </button>
        <p className="flex-1 text-center text-sm font-semibold text-[var(--text)]">
          {weekLabel(weekNum, dates)}
        </p>
        <button onClick={nextWeek}
          className="w-8 h-8 rounded-lg border border-[var(--border)] bg-white flex items-center justify-center hover:bg-gray-50 transition-colors cursor-pointer">
          <IconChevronRight size={16} className="text-[var(--text-sub)]" />
        </button>
      </div>

      {/* 6-day chip selector for the loaded week */}
      <WeekDayChips
        dates={dates}
        selectedDate={selectedDate}
        todayStr={todayStr}
        onSelect={setSelectedDate}
        turnos={apiData?.turnos ?? []}
        capacidades={apiData?.capacidades ?? {}}
        diasCerrados={apiData?.diasCerrados ?? {}}
        especiales={apiData?.especiales ?? {}}
        soloManicuras={isCompras}
      />

      {/* Tabs */}
      {apiData && (groups.length > 0 || isAdminOrEncargada) && (
        <div className="flex gap-1 bg-gray-100 rounded-xl p-1">
          {groups.length > 0 && (
            <>
              <button
                onClick={() => setTab('ocupacion')}
                className={`flex-1 py-1.5 text-sm font-medium rounded-lg transition-all cursor-pointer ${
                  tab === 'ocupacion'
                    ? 'bg-white text-[var(--text)] shadow-sm'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-sub)]'
                }`}>
                Ocupación
              </button>
              <button
                onClick={() => setTab('disponibles')}
                className={`flex-1 py-1.5 text-sm font-medium rounded-lg transition-all cursor-pointer ${
                  tab === 'disponibles'
                    ? 'bg-white text-[var(--text)] shadow-sm'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-sub)]'
                }`}>
                Disponibles
                {hasAvailable && !cerrado && tab !== 'disponibles' && (
                  <span className="ml-1.5 inline-flex items-center justify-center w-1.5 h-1.5 rounded-full bg-emerald-400" />
                )}
              </button>
            </>
          )}
          {isAdminOrEncargada && (
            <button
              onClick={() => setTab('aprobaciones')}
              className={`flex-1 py-1.5 text-sm font-medium rounded-lg transition-all cursor-pointer ${
                tab === 'aprobaciones'
                  ? 'bg-white text-[var(--text)] shadow-sm'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-sub)]'
              }`}>
              Aprobaciones
              {pendingAprobaciones > 0 && tab !== 'aprobaciones' && (
                <span className="ml-1.5 inline-flex items-center justify-center w-1.5 h-1.5 rounded-full bg-red-500" />
              )}
            </button>
          )}
        </div>
      )}

      {/* Content */}
      {tab === 'aprobaciones' && isAdminOrEncargada ? (
        <Aprobaciones isAdmin={user.rol === 'admin' || user.rol === 'Admin'} onChange={cargarApiData} />
      ) : loading ? (
        <div className="py-16"><Spinner /></div>
      ) : error ? (
        <div className="py-10 text-center text-sm text-red-500">{error}</div>
      ) : !apiData ? null : cerrado ? (
        <div className="bg-white rounded-2xl border border-[var(--border)] py-14 text-center">
          <IconLock size={26} className="text-[var(--text-muted)] mx-auto mb-2" />
          <p className="text-sm font-semibold text-[var(--text)]">Local cerrado</p>
          {motivoCierre && <p className="text-xs text-[var(--text-muted)] mt-1">{motivoCierre}</p>}
          <p className="text-xs text-[var(--text-muted)] mt-1">No hay mesas ni espacios de trabajo este día</p>
        </div>
      ) : groups.length === 0 ? (
        <div className="bg-white rounded-2xl border border-[var(--border)] py-14 text-center">
          <p className="text-sm text-[var(--text-muted)]">Sin turnos cargados para esta semana</p>
          <p className="text-xs text-[var(--text-muted)] mt-1">Importá los horarios desde Fresha para ver la ocupación</p>
        </div>
      ) : tab === 'ocupacion' ? (
        <div className="space-y-3">
          {groups.map(equipo => (
            <GanttSection
              key={equipo}
              equipo={equipo}
              capacity={apiData.capacidades[equipo] ?? 8}
              shifts={apiData.turnos.filter(t => t.equipo === equipo)}
              selectedDate={selectedDate}
            />
          ))}
        </div>
      ) : (
        <div className="space-y-3">
          {groups.map(equipo => (
            <AvailableSection
              lim={apiData.especiales?.[selectedDate]}
              key={equipo}
              equipo={equipo}
              capacity={apiData.capacidades[equipo] ?? 8}
              shifts={apiData.turnos.filter(t => t.equipo === equipo)}
              selectedDate={selectedDate}
            />
          ))}
          {!hasAvailable && (
            <div className="bg-white rounded-2xl border border-[var(--border)] py-10 text-center">
              <p className="text-sm text-[var(--text-muted)]">Sin huecos de +3h disponibles este día</p>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
