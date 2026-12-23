'use client'

// Generador de transferencias: arma la tabla Nombre / CBU-Alias / Monto para pasarle a la IA de
// Mercado Pago y hacer transferencias masivas. Dos modos:
//  - Liquidación del mes: el monto de "Transferencia" de cada persona (lo importado del Excel).
//  - Bono: un monto fijo para todas las personas activas.
// Se puede sacar a personas (tilde) o equipos enteros; lo que se saca queda recordado en este equipo.
import { useEffect, useMemo, useState } from 'react'
import { Spinner } from '@/components/ui'
import { IconAlertCircle, IconCheck } from '@/components/ui/Icons'
import SelectorMultiple from '@/components/SelectorMultiple'
import { MESES } from '@/lib/liquidador'

type Modo = 'liquidacion' | 'bono'
interface Empleado { id: string; nombre: string; estado_cuenta: string; cbu_alias?: string | null; equipo?: { id: number; nombre: string } | null }
interface Pago { id: number; nombre_excel: string; usuario_id: string | null; transferencia: number }
interface Fila { clave: string; nombre: string; equipo: string; cbu: string; monto: number; aviso: string }

const fmtPeso = (n: number) => '$' + Math.round(n).toLocaleString('es-AR')
const LS = 'transferencias_excluidos'

function leerExcluidos(): { personas: string[]; equipos: string[] } {
  if (typeof window === 'undefined') return { personas: [], equipos: [] }
  try { const v = JSON.parse(localStorage.getItem(LS) || '{}'); return { personas: v.personas ?? [], equipos: v.equipos ?? [] } } catch { return { personas: [], equipos: [] } }
}

export function TransferenciasTab() {
  const hoy = new Date()
  // Por defecto, el mes anterior (la liquidación que se paga ahora)
  const [anio, setAnio] = useState(hoy.getMonth() === 0 ? hoy.getFullYear() - 1 : hoy.getFullYear())
  const [mes, setMes] = useState(hoy.getMonth() === 0 ? 12 : hoy.getMonth())
  const [modo, setModo] = useState<Modo>('liquidacion')
  const [montoBono, setMontoBono] = useState('100000')
  const [empleados, setEmpleados] = useState<Empleado[]>([])
  const [pagos, setPagos] = useState<{ de: string; lista: Pago[] }>({ de: '', lista: [] })
  const [excluidas, setExcluidas] = useState<string[]>(() => leerExcluidos().personas)
  const [equiposFuera, setEquiposFuera] = useState<string[]>(() => leerExcluidos().equipos)
  const [generada, setGenerada] = useState(false)
  const [copiado, setCopiado] = useState(false)

  useEffect(() => { try { localStorage.setItem(LS, JSON.stringify({ personas: excluidas, equipos: equiposFuera })) } catch {} }, [excluidas, equiposFuera])

  useEffect(() => {
    fetch('/api/empleados?estado=activo').then(r => r.json()).then(d => setEmpleados(Array.isArray(d) ? d : [])).catch(() => {})
  }, [])
  const claveMes = `${anio}-${mes}`
  useEffect(() => {
    fetch(`/api/liquidador/pagos?anio=${anio}&mes=${mes}`).then(r => r.json())
      .then(d => setPagos({ de: `${anio}-${mes}`, lista: Array.isArray(d) ? d : [] }))
      .catch(() => setPagos({ de: `${anio}-${mes}`, lista: [] }))
  }, [anio, mes])
  const cargando = modo === 'liquidacion' && pagos.de !== claveMes

  const porId = useMemo(() => new Map(empleados.map(e => [e.id, e])), [empleados])
  const equipos = useMemo(() => [...new Set(empleados.map(e => e.equipo?.nombre).filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b, 'es')), [empleados])

  // Todas las filas posibles del modo elegido (antes de sacar personas/equipos)
  const filas: Fila[] = useMemo(() => {
    if (modo === 'bono') {
      const monto = Math.round(Number(montoBono) || 0)
      return empleados
        .filter(e => e.estado_cuenta !== 'archivado')
        .map(e => ({ clave: e.id, nombre: e.nombre, equipo: e.equipo?.nombre ?? '', cbu: e.cbu_alias ?? '', monto, aviso: e.cbu_alias ? '' : 'Falta CBU/Alias en su perfil' }))
        .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))
    }
    return pagos.lista
      .filter(p => p.transferencia > 0)
      .map(p => {
        const e = p.usuario_id ? porId.get(p.usuario_id) : undefined
        const cbu = e?.cbu_alias ?? ''
        const aviso = !p.usuario_id ? 'No está vinculada a una persona de la app' : !e ? 'Persona archivada' : !cbu ? 'Falta CBU/Alias en su perfil' : ''
        return { clave: p.usuario_id ?? `excel:${p.nombre_excel}`, nombre: e?.nombre ?? p.nombre_excel, equipo: e?.equipo?.nombre ?? '', cbu, monto: p.transferencia, aviso }
      })
      .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))
  }, [modo, montoBono, empleados, pagos, porId])

  const fueraPorEquipo = (f: Fila) => !!f.equipo && equiposFuera.includes(f.equipo)
  const incluida = (f: Fila) => !f.aviso && !excluidas.includes(f.clave) && !fueraPorEquipo(f)
  const finales = filas.filter(incluida)
  const total = finales.reduce((s, f) => s + f.monto, 0)
  const conAviso = filas.filter(f => f.aviso && !fueraPorEquipo(f) && !excluidas.includes(f.clave))

  const alternar = (clave: string) => { setGenerada(false); setExcluidas(x => x.includes(clave) ? x.filter(c => c !== clave) : [...x, clave]) }

  const concepto = modo === 'bono' ? 'Bono fin de año' : `Liquidación ${MESES[mes - 1]} ${anio}`
  const textoTabla = ['Nombre\tCBU/Alias\tMonto', ...finales.map(f => `${f.nombre}\t${f.cbu}\t${f.monto}`)].join('\n')

  async function copiar() {
    try { await navigator.clipboard.writeText(textoTabla); setCopiado(true); setTimeout(() => setCopiado(false), 2500) } catch {}
  }
  function descargar() {
    const csv = ['Nombre;CBU/Alias;Monto', ...finales.map(f => `${f.nombre};${f.cbu};${f.monto}`)].join('\r\n')
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }))
    a.download = `Transferencias ${concepto}.csv`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 10000)
  }

  const mesAnterior = () => { setGenerada(false); if (mes === 1) { setAnio(anio - 1); setMes(12) } else setMes(mes - 1) }
  const mesSiguiente = () => { setGenerada(false); if (mes === 12) { setAnio(anio + 1); setMes(1) } else setMes(mes + 1) }
  const campo = 'w-full h-11 px-3 bg-white border border-[var(--border)] rounded-xl text-[var(--text)] outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary-light)] lg:text-sm'

  return (
    <div className="space-y-4">
      {/* Qué se transfiere */}
      <div className="bg-white rounded-xl border border-gray-200/60 p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="min-w-0">
            <label className="block text-[13px] font-medium text-[var(--text-sub)] mb-1.5">Qué se transfiere</label>
            <select value={modo} onChange={e => { setModo(e.target.value as Modo); setGenerada(false) }} style={{ fontSize: 16 }} className={campo}>
              <option value="liquidacion">Liquidación del mes</option>
              <option value="bono">Bono (mismo monto para todas)</option>
            </select>
          </div>
          {modo === 'liquidacion' ? (
            <div className="min-w-0">
              <label className="block text-[13px] font-medium text-[var(--text-sub)] mb-1.5">Mes</label>
              <div className="h-11 flex items-center justify-between border border-[var(--border)] rounded-xl px-1">
                <button onClick={mesAnterior} className="w-9 h-9 rounded-lg hover:bg-gray-100 cursor-pointer text-gray-500 text-lg">‹</button>
                <span className="text-[14px] font-semibold">{MESES[mes - 1]} {anio}</span>
                <button onClick={mesSiguiente} className="w-9 h-9 rounded-lg hover:bg-gray-100 cursor-pointer text-gray-500 text-lg">›</button>
              </div>
            </div>
          ) : (
            <div className="min-w-0">
              <label className="block text-[13px] font-medium text-[var(--text-sub)] mb-1.5">Monto por persona</label>
              <input type="number" inputMode="numeric" value={montoBono} onChange={e => { setMontoBono(e.target.value); setGenerada(false) }} style={{ fontSize: 16 }} className={campo} />
            </div>
          )}
        </div>
        <div className="min-w-0">
          <label className="block text-[13px] font-medium text-[var(--text-sub)] mb-1.5">Equipos que no se incluyen</label>
          <SelectorMultiple opciones={equipos.map(e => [e, e] as [string, string])} valor={equiposFuera} onChange={v => { setEquiposFuera(v); setGenerada(false) }} nombre="equipos" />
        </div>
      </div>

      {/* Personas: con tilde se incluyen */}
      {cargando ? <Spinner /> : !filas.length ? (
        <p className="text-[13px] text-[var(--text-sub)] text-center py-8">
          {modo === 'liquidacion' ? `No hay montos de transferencia en ${MESES[mes - 1]} ${anio}. Importá el Excel del mes en la pestaña Liquidaciones.` : 'No hay personas activas.'}
        </p>
      ) : (
        <div className="bg-white rounded-xl border border-gray-200/60 divide-y divide-gray-100">
          <div className="px-4 py-2.5 flex items-center justify-between text-[12px] text-[var(--text-sub)]">
            <span>Destildá a quien no tenga que cobrar</span>
            <span>{finales.length} de {filas.length}</span>
          </div>
          {filas.map(f => {
            const fueraEq = fueraPorEquipo(f)
            const tildada = incluida(f)
            return (
              <label key={f.clave} className={`flex items-center gap-3 px-4 py-2.5 ${f.aviso || fueraEq ? 'opacity-60' : 'cursor-pointer'}`}>
                <input type="checkbox" checked={tildada} disabled={!!f.aviso || fueraEq} onChange={() => alternar(f.clave)} className="w-5 h-5 accent-[#764ba2] shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className="text-[13px] font-semibold truncate">{f.nombre}</p>
                  <p className={`text-[11px] truncate ${f.aviso ? 'text-amber-600' : 'text-gray-400'}`}>
                    {f.aviso || (fueraEq ? `Equipo ${f.equipo} excluido` : f.cbu)}
                  </p>
                </div>
                <span className="text-[13px] font-semibold tabular-nums shrink-0">{fmtPeso(f.monto)}</span>
              </label>
            )
          })}
        </div>
      )}

      {conAviso.length > 0 && (
        <div className="flex items-start gap-2 p-3 bg-amber-50 border border-amber-200 rounded-xl">
          <IconAlertCircle size={15} className="text-amber-500 shrink-0 mt-0.5" />
          <p className="text-[12px] text-amber-800">
            {conAviso.length === 1 ? '1 persona queda afuera' : `${conAviso.length} personas quedan afuera`} hasta que se complete el dato que falta: {conAviso.map(f => f.nombre).join(', ')}.
          </p>
        </div>
      )}

      {filas.length > 0 && (
        <button onClick={() => setGenerada(true)} disabled={!finales.length}
          className="w-full h-11 rounded-xl bg-[image:var(--gradient)] text-white text-[14px] font-semibold cursor-pointer disabled:opacity-40">
          Generar tabla · {finales.length} {finales.length === 1 ? 'transferencia' : 'transferencias'} · {fmtPeso(total)}
        </button>
      )}

      {/* Tabla para Mercado Pago */}
      {generada && finales.length > 0 && (
        <div className="bg-white rounded-xl border border-gray-200/60 overflow-hidden">
          <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 border-b border-gray-100">
            <p className="text-[13px] font-semibold">{concepto}</p>
            <div className="flex gap-2">
              <button onClick={copiar} className="h-9 px-3 rounded-lg bg-[var(--primary)] text-white text-[12px] font-semibold cursor-pointer flex items-center gap-1.5">
                {copiado ? <><IconCheck size={14} />Copiada</> : 'Copiar tabla'}
              </button>
              <button onClick={descargar} className="h-9 px-3 rounded-lg border border-gray-200 text-[12px] font-semibold cursor-pointer">Descargar CSV</button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead>
                <tr className="bg-gray-50 text-[11px] text-gray-500 uppercase tracking-wider">
                  <th className="text-left py-2 px-4 font-semibold">Nombre</th>
                  <th className="text-left py-2 px-4 font-semibold">CBU/Alias</th>
                  <th className="text-right py-2 px-4 font-semibold">Monto</th>
                </tr>
              </thead>
              <tbody>
                {finales.map(f => (
                  <tr key={f.clave} className="border-t border-gray-100">
                    <td className="py-2 px-4 whitespace-nowrap">{f.nombre}</td>
                    <td className="py-2 px-4 font-mono text-[12px] break-all">{f.cbu}</td>
                    <td className="py-2 px-4 text-right tabular-nums whitespace-nowrap">{fmtPeso(f.monto)}</td>
                  </tr>
                ))}
                <tr className="border-t border-gray-200 font-semibold">
                  <td className="py-2 px-4" colSpan={2}>Total ({finales.length})</td>
                  <td className="py-2 px-4 text-right tabular-nums whitespace-nowrap">{fmtPeso(total)}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="px-4 py-2.5 text-[11px] text-gray-400 border-t border-gray-100">&quot;Copiar tabla&quot; la copia lista para pegar en la IA de Mercado Pago (nombre, CBU/Alias y monto sin signos).</p>
        </div>
      )}
    </div>
  )
}
