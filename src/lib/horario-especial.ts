import { supabaseAdmin } from '@/lib/supabase-admin'
import { toMin } from '@/lib/gaps'

// Horario especial del local un día (ej. Jue 24/12 de 09:00 a 18:00): Espacio de trabajo no ofrece mesas fuera de ese horario.
// Se carga en Espacio de trabajo → Ajustes. Se guarda en configuracion (clave horarios_especiales_local).
export type HorarioEspecial = { fecha: string; desde: string; hasta: string }
const CLAVE = 'horarios_especiales_local'
const hora = (x: unknown) => /^\d{2}:\d{2}$/.test(String(x ?? '')) ? String(x) : null

export async function getHorariosEspeciales(): Promise<HorarioEspecial[]> {
  const { data } = await supabaseAdmin.from('configuracion').select('valor').eq('clave', CLAVE).maybeSingle()
  return ((data?.valor as { dias?: HorarioEspecial[] } | null)?.dias ?? []).sort((a, b) => a.fecha.localeCompare(b.fecha))
}

export async function setHorariosEspeciales(dias: unknown[]): Promise<HorarioEspecial[]> {
  const limpios = dias.map(x => x as Record<string, unknown>).map(x => ({ fecha: String(x.fecha ?? ''), desde: hora(x.desde), hasta: hora(x.hasta) }))
    .filter((x): x is HorarioEspecial => /^\d{4}-\d{2}-\d{2}$/.test(x.fecha) && !!x.desde && !!x.hasta && toMin(x.desde) < toMin(x.hasta))
  const unicos = [...new Map(limpios.map(x => [x.fecha, x])).values()].sort((a, b) => a.fecha.localeCompare(b.fecha))
  await supabaseAdmin.from('configuracion').upsert({ clave: CLAVE, valor: { dias: unicos } }, { onConflict: 'clave' })
  return unicos
}

// fecha → límites del día en minutos, para findGapsForDay
export async function limitesPorFecha(): Promise<Map<string, { inicio: number; fin: number }>> {
  return new Map((await getHorariosEspeciales().catch(() => [])).map(x => [x.fecha, { inicio: toMin(x.desde), fin: toMin(x.hasta) }]))
}
