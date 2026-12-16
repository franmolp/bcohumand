// Lógica compartida (server + client) para calcular huecos de "puestos libres" por equipo.
// Espejo de la que ya usa /dashboard/espacio-trabajo/client.tsx para su pestaña "Disponibles" —
// se porta acá para poder reusarla desde API routes y el cron sin duplicar la clasificación
// de equipos (que es por substring del nombre, así que interesa que sea una única fuente).

export interface TurnoBasico {
  usuario_id: string
  fecha: string
  inicio: string
  fin: string
}

const GANTT_START = 9 * 60
const GANTT_END = 20 * 60
export const MIN_GAP_MINUTOS = 3 * 60
const MIN_GAP_MINUTOS_MASAJES = 60
// Piso para los huecos cortos "de extensión": un hueco de 1hs a 3hs no se ofrece
// a todo el equipo, pero sí a quien tenga un turno propio pegado (arranca justo
// donde termina el hueco, o termina justo donde empieza) para entrar antes o
// quedarse más. Tolerancia de 30' para contemplar el corte de mediodía (14:30/15).
export const MIN_GAP_CONTIGUO = 60
const TOLERANCIA_CONTIGUO = 30

// 'entrar_antes' = el hueco está justo antes de un turno mío (puedo entrar antes)
// 'quedarse_mas' = el hueco está justo después de un turno mío (puedo quedarme más)
// 'ambos'        = cae entre dos turnos míos del día (completo la jornada)
export type TipoContiguidad = 'entrar_antes' | 'quedarse_mas' | 'ambos'

// ¿El hueco [startMin, endMin] está pegado a alguno de mis turnos ese día, y de qué lado?
export function contiguidadConTurno(
  startMin: number,
  endMin: number,
  misTurnos: { inicio: number; fin: number }[],
): TipoContiguidad | null {
  let puedeQuedarse = false   // hueco pegado DESPUÉS de un turno mío
  let puedeEntrarAntes = false // hueco pegado ANTES de un turno mío
  for (const t of misTurnos) {
    const huecoDespuesDeMiTurno = startMin - t.fin   // el hueco arranca después de que termino
    const huecoAntesDeMiTurno = t.inicio - endMin    // el hueco termina antes de que arranco
    if (huecoDespuesDeMiTurno >= -1 && huecoDespuesDeMiTurno <= TOLERANCIA_CONTIGUO) puedeQuedarse = true
    if (huecoAntesDeMiTurno >= -1 && huecoAntesDeMiTurno <= TOLERANCIA_CONTIGUO) puedeEntrarAntes = true
  }
  if (puedeQuedarse && puedeEntrarAntes) return 'ambos'
  if (puedeQuedarse) return 'quedarse_mas'
  if (puedeEntrarAntes) return 'entrar_antes'
  return null
}

// ¿El hueco [startMin, endMin] está pegado a alguno de mis turnos ese día?
export function esContiguoAturno(
  startMin: number,
  endMin: number,
  misTurnos: { inicio: number; fin: number }[],
): boolean {
  return contiguidadConTurno(startMin, endMin, misTurnos) !== null
}

function normalizeEquipo(equipo: string): string {
  return equipo.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
}

export function isRecepcion(equipo: string): boolean {
  return normalizeEquipo(equipo).includes('recep')
}

export function isPeluqueria(equipo: string): boolean {
  return normalizeEquipo(equipo).includes('peluq')
}

export function isMasajistaODepiladora(equipo: string): boolean {
  const n = normalizeEquipo(equipo)
  return n.includes('masaj') || n.includes('depilac')
}

export function isManicura(equipo: string): boolean {
  return !isRecepcion(equipo) && !isPeluqueria(equipo) && !isMasajistaODepiladora(equipo)
}

// Masajistas/depiladoras pueden ofrecer/pedir huecos cortos entre turnos propios (ej. la 1:30hs
// libre de una compañera que termina antes de lo habitual) — el resto sigue en el mínimo de 3hs.
export function minGapParaEquipo(equipo: string): number {
  return isMasajistaODepiladora(equipo) ? MIN_GAP_MINUTOS_MASAJES : MIN_GAP_MINUTOS
}

// 'mesa' | 'box' = equipo elegible para la dinámica de puestos libres. null = no participa
// (peluquería, recepción, sin equipo asignado, o cualquier equipo que no exista todavía).
export function tipoRecurso(equipo: string): 'mesa' | 'box' | null {
  if (!equipo) return null
  if (isMasajistaODepiladora(equipo)) return 'box'
  if (isPeluqueria(equipo) || isRecepcion(equipo)) return null
  return 'mesa'
}

// Concordancia de género para armar oraciones ("una mesa" / "un box")
export function conArticulo(tipo: 'mesa' | 'box'): string {
  return tipo === 'box' ? 'un box' : 'una mesa'
}
export function conArticuloDef(tipo: 'mesa' | 'box'): string {
  return tipo === 'box' ? 'el box' : 'la mesa'
}
export function deArticulo(tipo: 'mesa' | 'box'): string {
  return tipo === 'box' ? 'del box' : 'de la mesa'
}

export function defaultCapacity(equipoNombre: string): number {
  const n = normalizeEquipo(equipoNombre)
  if (n.includes('peluq')) return 4
  if (n.includes('masaj') || n.includes('depilac')) return 2
  if (n.includes('recep')) return 1
  return 8
}

export function toMin(t: string): number {
  const [h, m] = t.split(':').map(Number)
  return h * 60 + (m || 0)
}

export function minToStr(m: number): string {
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

export function assignLanes<T extends { inicio: string; fin: string }>(shifts: T[]): (T & { lane: number })[] {
  const sorted = [...shifts].sort((a, b) => a.inicio.localeCompare(b.inicio))
  const laneEndMins: number[] = []
  return sorted.map(s => {
    const startM = toMin(s.inicio)
    // Best-fit: entre las mesas libres (las que terminaron <= inicio de este turno),
    // elegir la que se desocupó MÁS TARDE (la que recién quedó libre), para apilar
    // los turnos contiguos en la misma mesa y dejar intactos los bloques libres
    // grandes — así se pueden ofrecer como turno completo o quedar libres, en vez
    // de partirlos en pedacitos inútiles. (Usa la misma cantidad de mesas que el
    // first-fit; solo cambia a cuál va cada turno.)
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

// Tramos de [start, end] donde la ocupación real (cantidad de turnos solapados) es
// MENOR a la capacidad — o sea, donde de verdad hay al menos una mesa/box libre.
// Sirve para no ofrecer un puesto en un horario que ya está lleno aunque un carril
// quede ocioso: eso pasa cuando un turno quedó sobrecargado (ej. 9 personas en 8
// mesas), porque el carril extra deja un hueco "fantasma" en la otra mitad del día.
function tramosConCupo(
  intervalos: { inicio: number; fin: number }[],
  capacity: number,
  start: number,
  end: number
): { start: number; end: number }[] {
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
      if (ultimo && ultimo.end === a) ultimo.end = b // fusiona tramos contiguos
      else tramos.push({ start: a, end: b })
    }
  }
  return tramos
}

// Huecos >= MIN_GAP_MINUTOS por carril, para un solo día de un solo equipo.
// Turnos de una misma persona separados por un corte corto (el de mediodía, 14:30 a 15:00) se muestran y cuentan
// como un solo bloque: es un doble turno en la misma mesa, no dos turnos sueltos.
export const UNIR_TURNOS_HASTA_MIN = 30

// Ocupación real de un día, igual que la vista de Ocupación del Espacio de trabajo: los turnos base más los
// puestos aprobados, unidos por persona (una persona ocupa UNA sola mesa aunque su base y un puesto aprobado se
// toquen, se pisen o estén separados solo por el corte de mediodía). Un puesto aprobado que ya quedó dentro del turno base de esa persona no suma nada.
// Así los huecos salen de la ocupación de verdad: antes los aprobados se descontaban del número de mesa
// guardado al aprobarlos, y si las mesas se reacomodaban quedaba libre otra mesa que en realidad estaba ocupada.
export function ocupacionDelDia(
  base: { usuario_id: string; inicio: string; fin: string }[],
  aprobados: { usuario_id: string; inicio: string; fin: string }[],
): { usuario_id: string; inicio: string; fin: string }[] {
  const vigentes = aprobados.filter(a => !base.some(t => t.usuario_id === a.usuario_id && toMin(t.inicio) <= toMin(a.inicio) && toMin(t.fin) >= toMin(a.fin)))
  const porPersona = new Map<string, { usuario_id: string; inicio: string; fin: string }[]>()
  for (const t of [...base, ...vigentes]) {
    if (!porPersona.has(t.usuario_id)) porPersona.set(t.usuario_id, [])
    porPersona.get(t.usuario_id)!.push(t)
  }
  const out: { usuario_id: string; inicio: string; fin: string }[] = []
  for (const lista of porPersona.values()) {
    let cur: { usuario_id: string; inicio: string; fin: string } | null = null
    for (const t of [...lista].sort((a, b) => toMin(a.inicio) - toMin(b.inicio))) {
      if (cur && toMin(t.inicio) <= toMin(cur.fin) + UNIR_TURNOS_HASTA_MIN) { if (toMin(t.fin) > toMin(cur.fin)) cur.fin = t.fin }
      else { cur = { usuario_id: t.usuario_id, inicio: t.inicio, fin: t.fin }; out.push(cur) }
    }
  }
  return out
}

export function findGapsForDay<T extends { inicio: string; fin: string }>(
  shifts: T[],
  capacity: number,
  minGapMinutos: number = MIN_GAP_MINUTOS,
  // Horario especial del local ese día (ej. 24/12 hasta las 18:00); sin él, de 09:00 a 20:00
  limites?: { inicio: number; fin: number } | null
): { lane: number; start: number; end: number }[] {
  const INI = limites?.inicio ?? GANTT_START, FIN = limites?.fin ?? GANTT_END
  const withLanes = assignLanes(shifts)
  const usedLanes = withLanes.length > 0 ? Math.max(...withLanes.map(t => t.lane)) + 1 : 0
  const totalLanes = Math.max(capacity > 0 ? capacity : 0, usedLanes)

  // Tramos del día con cupo real (ocupación < capacidad). Si no hay capacidad
  // definida (<=0) no recortamos nada y se comporta como antes.
  const conCupo = capacity > 0
    ? tramosConCupo(shifts.map(s => ({ inicio: toMin(s.inicio), fin: toMin(s.fin) })), capacity, INI, FIN)
    : null

  const result: { lane: number; start: number; end: number }[] = []

  // Agrega un hueco recortado a los tramos con cupo (para que un carril ocioso no
  // ofrezca mesa en un horario que en realidad está lleno). Cada pedazo que sigue
  // siendo >= al mínimo se agrega por separado.
  const pushGap = (lane: number, gStart: number, gEnd: number) => {
    if (gEnd - gStart < minGapMinutos) return
    if (!conCupo) { result.push({ lane, start: gStart, end: gEnd }); return }
    for (const t of conCupo) {
      const s = Math.max(gStart, t.start)
      const e = Math.min(gEnd, t.end)
      if (e - s >= minGapMinutos) result.push({ lane, start: s, end: e })
    }
  }

  for (let lane = 0; lane < totalLanes; lane++) {
    const laneShifts = withLanes
      .filter(t => t.lane === lane)
      .sort((a, b) => toMin(a.inicio) - toMin(b.inicio))

    let cursor = INI
    for (const shift of laneShifts) {
      const s = toMin(shift.inicio)
      const e = toMin(shift.fin)
      if (Math.min(s, FIN) - cursor >= minGapMinutos) pushGap(lane, cursor, Math.min(s, FIN))
      cursor = Math.max(cursor, e)
    }
    if (FIN - cursor >= minGapMinutos) pushGap(lane, cursor, FIN)
  }

  return result
}

export function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd
}

export interface TurnoCanonico { inicio: number; fin: number; label: 'Mañana' | 'Tarde' }

// Franjas fijas de turno mañana/tarde: manicura tiene un corte de descanso 14:30-15:00,
// masajes/depilación no.
export function turnosDeTipo(tipo: 'mesa' | 'box'): TurnoCanonico[] {
  return tipo === 'box'
    ? [{ inicio: 9 * 60, fin: 15 * 60, label: 'Mañana' }, { inicio: 15 * 60, fin: 20 * 60, label: 'Tarde' }]
    : [{ inicio: 9 * 60, fin: 14 * 60 + 30, label: 'Mañana' }, { inicio: 15 * 60, fin: 20 * 60, label: 'Tarde' }]
}

function restarIntervalo(
  piezas: { start: number; end: number }[],
  sub: { start: number; end: number }
): { start: number; end: number }[] {
  const siguientes: { start: number; end: number }[] = []
  for (const p of piezas) {
    if (sub.end <= p.start || sub.start >= p.end) { siguientes.push(p); continue }
    if (sub.start > p.start) siguientes.push({ start: p.start, end: sub.start })
    if (sub.end < p.end) siguientes.push({ start: sub.end, end: p.end })
  }
  return siguientes
}

// Resta intervalos ya aprobados (por carril) de los huecos crudos — puede partir un hueco en dos
// si el aprobado quedó en el medio, o recortar una punta.
export function restarAprobados(
  gaps: { lane: number; start: number; end: number }[],
  aprobados: { lane: number; start: number; end: number }[],
  minGapMinutos: number = MIN_GAP_MINUTOS
): { lane: number; start: number; end: number }[] {
  const result: { lane: number; start: number; end: number }[] = []
  for (const gap of gaps) {
    let piezas = [{ start: gap.start, end: gap.end }]
    for (const ap of aprobados.filter(a => a.lane === gap.lane)) {
      piezas = restarIntervalo(piezas, ap)
    }
    for (const p of piezas) {
      if (p.end - p.start >= minGapMinutos) result.push({ lane: gap.lane, start: p.start, end: p.end })
    }
  }
  return result
}

// Descompone un hueco crudo en los turnos canónicos (mañana/tarde) que entren completos, más lo
// que sobre (si alcanza el mínimo) sin etiqueta de turno. Así una empleada nunca ve "todo el día
// disponible" como un solo bloque: si el hueco cubre un turno entero, se lo ofrecemos aparte.
export function decomponerGap(
  gap: { start: number; end: number },
  tipo: 'mesa' | 'box',
  minGapMinutos: number = MIN_GAP_MINUTOS
): { start: number; end: number; label: 'Mañana' | 'Tarde' | null }[] {
  const piezas: { start: number; end: number; label: 'Mañana' | 'Tarde' | null }[] = []
  let restante = [{ start: gap.start, end: gap.end }]

  for (const turno of turnosDeTipo(tipo)) {
    const contenedor = restante.find(r => r.start <= turno.inicio && r.end >= turno.fin)
    if (!contenedor) continue
    piezas.push({ start: turno.inicio, end: turno.fin, label: turno.label })
    restante = restarIntervalo(restante, { start: turno.inicio, end: turno.fin })
  }

  for (const r of restante) {
    if (r.end - r.start >= minGapMinutos) piezas.push({ start: r.start, end: r.end, label: null })
  }

  return piezas
}
