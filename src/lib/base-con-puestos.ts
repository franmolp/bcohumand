import { toMin } from '@/lib/gaps'

// Horario base de asistencia = horarios_base + puestos aprobados en Espacio de trabajo.
// Un puesto aprobado (ej. una manicura de 9 a 14:30 que toma 15 a 20) habilita a la persona en
// BCO Turnos y le dan turnos, pero no se guarda en horarios_base: sin esto Asistencia le mostraba
// solo 09:00–14:30 y le restaba las horas de la tarde.
export type BloqueBase = { inicio: string; fin: string }
export type PuestoAprobado = { usuario_id: string; fecha: string; hora_inicio: string; hora_fin: string }

const aHora = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00`

// Minutos de [ini, fin) que no tapa ningún bloque
function minutosLibres(ini: number, fin: number, bloques: BloqueBase[]) {
  let tramos: [number, number][] = [[ini, fin]]
  for (const b of bloques) {
    const bi = toMin(b.inicio), bf = toMin(b.fin)
    tramos = tramos.flatMap(([a, z]): [number, number][] =>
      bf <= a || bi >= z ? [[a, z]] : [...(bi > a ? [[a, bi] as [number, number]] : []), ...(bf < z ? [[bf, z] as [number, number]] : [])])
  }
  return tramos.reduce((s, [a, z]) => s + (z - a), 0)
}

// Suma a cada día (clave `usuario|fecha`) los puestos aprobados: amplía inicio/fin y agrega solo las
// horas que no estaban ya en el horario base (si el puesto queda dentro del base, no cambia nada).
export function sumarPuestosAprobados<T extends { inicio: string; fin: string; horas: number }>(
  mapa: Map<string, T>,
  bloques: Map<string, BloqueBase[]>,
  puestos: PuestoAprobado[],
  crear: (p: PuestoAprobado) => T,
) {
  for (const p of puestos) {
    if (!p.hora_inicio || !p.hora_fin) continue
    const key = `${p.usuario_id}|${p.fecha}`
    const ini = toMin(p.hora_inicio), fin = toMin(p.hora_fin)
    if (fin <= ini) continue
    const lista = bloques.get(key) ?? []
    const extra = minutosLibres(ini, fin, lista)
    if (!extra) continue
    const ex = mapa.get(key)
    if (!ex) mapa.set(key, { ...crear(p), inicio: aHora(ini), fin: aHora(fin), horas: extra / 60 })
    else {
      if (ini < toMin(ex.inicio)) ex.inicio = aHora(ini)
      if (fin > toMin(ex.fin)) ex.fin = aHora(fin)
      ex.horas += extra / 60
    }
    bloques.set(key, [...lista, { inicio: p.hora_inicio, fin: p.hora_fin }])
  }
}
