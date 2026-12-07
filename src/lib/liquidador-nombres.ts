import { supabaseAdmin } from '@/lib/supabase-admin'

// Cruza los nombres del Excel de liquidaciones con las personas de la app: sin importar tildes,
// mayúsculas ni espacios de más, y usando los alias cargados (liquidacion_alias) cuando el nombre
// del Excel no es igual al de la app.
export const normNombre = (s: string) => s.trim().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').toLowerCase()

export async function mapaNombresLiquidacion(): Promise<(nombre: string) => string | null> {
  const [{ data: usuarios }, { data: alias }] = await Promise.all([
    supabaseAdmin.from('usuarios').select('id, nombre'),
    supabaseAdmin.from('liquidacion_alias').select('alias_csv, usuario_id'),
  ])
  const mapa = new Map<string, string>()
  for (const u of usuarios ?? []) if (u.nombre) mapa.set(normNombre(u.nombre), u.id)
  for (const a of alias ?? []) if (a.alias_csv && a.usuario_id) mapa.set(normNombre(a.alias_csv), a.usuario_id)
  return (nombre: string) => mapa.get(normNombre(nombre)) ?? null
}
