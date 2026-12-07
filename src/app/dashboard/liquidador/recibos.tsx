'use client'

import { useState, useEffect } from 'react'
import { Button, Spinner, Toast } from '@/components/ui'
import { IconPlus, IconFileText, IconCheck, IconAlertCircle, IconX, IconEye, IconEyeOff } from '@/components/ui/Icons'
import { MESES } from '@/lib/liquidador'
import type { SessionUser } from '@/types'
import FileViewer from '@/components/FileViewer'
import { cargarPdfjs } from '@/lib/pdfjs'

// ─── Types ──────────────────────────────────────────────────────────────────────

interface ReciboProcesado {
  pageIndex: number
  nombreRaw: string
  nombreFormateado: string
  nombreEditado?: string   // override manual del usuario
  mesStr: string
  anioStr: string
  pdfBase64: string
  previewUrl: string
  status: 'pending' | 'uploading' | 'uploaded' | 'error'
  errorMsg?: string
  storageUrl?: string
  nombreArchivo: string
}

function buildNombreArchivo(nombre: string, mes: string) {
  return `${nombre} Liquidacion ${mes}.pdf`
}

interface ReciboDB {
  id: string
  anio: number
  mes: number
  nombre_empleada: string
  nombre_archivo: string
  storage_url: string
  subido_el: string
}

// ─── Helpers ───────────────────────────────────────────────────────────────────

function cap(s: string): string {
  if (!s) return ''
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase()
}

// "OJEDA ROCIO AYELEN" → "Rocio O"
function formatearNombrePDF(nombreRaw: string): string {
  const partes = nombreRaw.trim().split(/\s+/).filter(Boolean)
  if (partes.length === 0) return nombreRaw
  if (partes.length === 1) return cap(partes[0])
  return cap(partes[1]) + ' ' + partes[0].charAt(0).toUpperCase()
}

// "Rocio Ojeda" → "Rocio O"
export function normalizarNombre(nombre: string): string {
  const partes = nombre.trim().split(/\s+/).filter(Boolean)
  if (!partes.length) return nombre
  if (partes.length === 1) return cap(partes[0])
  return cap(partes[0]) + ' ' + partes[partes.length - 1].charAt(0).toUpperCase()
}

const SIG_KEY = 'humand_firma_empleador'

type PdfjsLib = {
  getDocument: (opts: object) => { promise: Promise<{
    numPages: number
    getPage: (n: number) => Promise<{
      getTextContent: () => Promise<{ items: { str: string; transform?: number[]; width?: number }[] }>
      getViewport: (o: { scale: number }) => { width: number; height: number }
      render: (o: { canvasContext: CanvasRenderingContext2D; viewport: unknown }) => { promise: Promise<void> }
    }>
  }> }
}

// Load pdfjs with local worker (no CDN → works on iOS Safari)
let _pdfjs: PdfjsLib | null = null
async function getPdfjsLib(): Promise<PdfjsLib> {
  if (_pdfjs) return _pdfjs
  _pdfjs = await cargarPdfjs<PdfjsLib>()
  return _pdfjs
}

// firmaX/firmaY: centro y base (normalizados 0..1) de la etiqueta "Firma Empleador"
// detectada en la página, para ubicar la firma del empleador arriba de ella.
interface PageMeta { nombre: string; mesStr: string | null; firmaX?: number; firmaY?: number }

const MESES_ES = 'Enero|Febrero|Marzo|Abril|Mayo|Junio|Julio|Agosto|Septiembre|Octubre|Noviembre|Diciembre'

function canonMes(s: string): string {
  const i = MESES.findIndex(m => m.toLowerCase() === s.toLowerCase())
  return i >= 0 ? MESES[i] : s
}

// Extract name + period from each page of the original PDF
async function extractPageMeta(file: File): Promise<PageMeta[]> {
  try {
    const pdfjs = await getPdfjsLib()
    const bytes = new Uint8Array(await file.arrayBuffer())
    const doc   = await pdfjs.getDocument({ data: bytes }).promise
    const result: PageMeta[] = []

    for (let i = 1; i <= doc.numPages; i++) {
      const page    = await doc.getPage(i)
      const vp      = page.getViewport({ scale: 1 })
      const content = await page.getTextContent()
      const strs    = content.items.map(it => it.str)
      const text    = strs.join(' ')

      // Log para diagnóstico (visible en consola del browser)
      console.log(`[PDF p${i}] items[0..15]:`, strs.slice(0, 15).join('|'))
      console.log(`[PDF p${i}] text:`, text.substring(0, 500))

      // ── Posición de la etiqueta "Firma Empleador" (para ubicar la firma arriba
      //    de ella). Coordenadas en espacio PDF (origen abajo-izquierda), igual que
      //    pdf-lib, normalizadas 0..1. Si no se encuentra, queda undefined y se usa
      //    un fallback fijo al firmar. OJO: "Firma Empleado" (sin 'r') NO matchea.
      let firmaX: number | undefined, firmaY: number | undefined
      for (const it of content.items) {
        if (it.transform && /firma\s+empleador/i.test(it.str)) {
          const w = it.width ?? 0
          firmaX = (it.transform[4] + w / 2) / vp.width
          firmaY = it.transform[5] / vp.height
          break
        }
      }

      let nombre = ''
      let mesStr: string | null = null

      // ── Formato nuevo (recibos 2026): fila "Mensual 09 2026 APELLIDO NOMBRE 27-...-x"
      //    MES y AÑO vienen como números en columnas separadas y el nombre va entre
      //    el AÑO y el CUIL del empleado (no confundir con el CUIT de la empresa). ──
      {
        const m = text.match(/\b(\d{1,2})\s+(20\d{2})\s+([A-ZÁÉÍÓÚÜÑ]{2,}(?:\s+[A-ZÁÉÍÓÚÜÑ]{2,}){1,5})\s+(\d{2}-\d{7,8}-\d)\b/)
        if (m) {
          const mn = parseInt(m[1], 10)
          if (mn >= 1 && mn <= 12) mesStr = MESES[mn - 1]
          const cand = m[3].trim().replace(/\s+/g, ' ')
          if (!/\b(EMPRESA|DOMICILIO|CONCEPTO|APELLIDO|NOMBRE|LEGAJO|SUELDO|JORNAL|ANTIG|CATEGOR|FUNCI|BANCO|MONTO|UNIDAD|BASE|MENSUAL)\b/i.test(cand)) {
            nombre = cand
          }
        }
      }

      // ── Período (fallback formato viejo) ──────────────────────────────────────
      // Acepta "Período Junio 2026", "Liquidación Junio 2026", o simplemente "Junio 2026"
      const rMeses = new RegExp(`(${MESES_ES})\\s+(20\\d{2})`, 'i')
      const periodMatch =
        text.match(new RegExp(`Per[ií]odo[\\s:]+(?:Liquidaci[oó]n[\\s]+)?(${MESES_ES})\\s+(20\\d{2})`, 'i')) ??
        text.match(new RegExp(`Liquidaci[oó]n[\\s:]+(?:Mensual[\\s]+)?(${MESES_ES})\\s+(20\\d{2})`, 'i')) ??
        text.match(rMeses)
      if (!mesStr && periodMatch) mesStr = canonMes(periodMatch[1])

      // ── Nombre — fallbacks formato viejo, primera estrategia que resulte gana ──

      // S1: "Apellido y Nombre:" → captura hasta CUIL/DNI/número de CUIL
      if (!nombre) {
        const m = text.match(
          /(?:Apellido\s+y\s+Nombre[s]?|Nombre[s]?\s+y\s+Apellido)\s*[:\-]?\s*(.{1,80}?)(?=\s{2,}|\s+CUIL|\s+DNI|\s+\d{2}[-.\s]\d|\s+Per[ií])/i
        )
        if (m?.[1]) {
          const c = m[1].trim().replace(/\s+/g, ' ')
          if (/[A-ZÁÉÍÓÚÜÑ]{2,}/.test(c) && !/^\d/.test(c)) nombre = c
        }
      }

      // S2: texto inmediatamente antes del número de CUIL (XX-XXXXXXXX-X o XX.XXXXXXXX.X)
      if (!nombre) {
        const cuilM = text.match(/\b(\d{2}[-.\s]\d{7,8}[-.\s]\d)\b/)
        if (cuilM) {
          const before = text
            .slice(Math.max(0, cuilM.index! - 220), cuilM.index!)
            .replace(/\bCUIL\s*[:\-]?\s*$/, '')
            .trimEnd()
          const m = before.match(/\b([A-ZÁÉÍÓÚÜÑ]{2,}(?:\s+[A-ZÁÉÍÓÚÜÑ]{2,}){1,3})\s*$/)
          if (m?.[1]) nombre = m[1].trim()
        }
      }

      // S3: ítem "CUIL" en array → tomar ítems ALL-CAPS inmediatamente anteriores
      if (!nombre) {
        for (let j = 0; j < strs.length; j++) {
          if (/^CUIL\s*:?$/i.test(strs[j].trim())) {
            const parts: string[] = []
            for (let k = j - 1; k >= Math.max(0, j - 12); k--) {
              const c = strs[k].trim()
              if (!c || /^[:\-\/·\s]+$/.test(c)) continue
              if (/^[A-ZÁÉÍÓÚÜÑ]{2,}(?: [A-ZÁÉÍÓÚÜÑ]{2,})*$/.test(c)) {
                parts.unshift(...c.split(/\s+/))
              } else break
            }
            if (parts.length >= 2) { nombre = parts.join(' '); break }
          }
        }
      }

      // S4: ítem que contiene "apellido" → ítems ALL-CAPS siguientes
      if (!nombre) {
        const lower = strs.map(s => s.toLowerCase())
        for (let j = 0; j < lower.length; j++) {
          if (lower[j].includes('apellido')) {
            const parts: string[] = []
            for (let k = j + 1; k < Math.min(j + 25, strs.length); k++) {
              const c = strs[k].trim()
              if (!c || /^[:\-\/·\s]+$/.test(c)) continue
              if (/^[A-ZÁÉÍÓÚÜÑ]{2,}(?: [A-ZÁÉÍÓÚÜÑ]{2,})*$/.test(c) && !/^(CUIL|DNI)$/.test(c)) {
                parts.push(...c.split(/\s+/))
              } else if (parts.length > 0) break
            }
            if (parts.length >= 2) { nombre = parts.join(' '); break }
          }
        }
      }

      // S5: campos "Apellido:" y "Nombre:" separados
      if (!nombre) {
        const ap = text.match(/\bApellido\s*[:\-]\s*([A-ZÁÉÍÓÚÜÑ]{2,}(?:\s+[A-ZÁÉÍÓÚÜÑ]{2,})*)/i)
        const nm = text.match(/\bNombres?\s*[:\-]\s*([A-ZÁÉÍÓÚÜÑ]{2,}(?:\s+[A-ZÁÉÍÓÚÜÑ]{2,})*)/i)
        if (ap?.[1] && nm?.[1]) nombre = ap[1].trim() + ' ' + nm[1].trim()
        else if (ap?.[1]) nombre = ap[1].trim()
      }

      console.log(`[PDF p${i}] nombre="${nombre}" mes="${mesStr ?? ''}" firma=(${firmaX?.toFixed(3)},${firmaY?.toFixed(3)})`)
      result.push({ nombre, mesStr, firmaX, firmaY })
    }
    return result
  } catch (e) {
    console.error('[extractPageMeta]', e)
    return []
  }
}

function toUint8(base64: string): Uint8Array {
  const bin = atob(base64)
  const arr = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i)
  return arr
}

function uint8ToBase64(bytes: Uint8Array): string {
  const CHUNK = 8192
  const parts: string[] = []
  for (let k = 0; k < bytes.length; k += CHUNK) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(k, k + CHUNK) as unknown as number[]))
  }
  return btoa(parts.join(''))
}

// Render page 1 of a single-page PDF to a JPEG thumbnail
async function renderThumbnail(pdfBase64: string): Promise<string> {
  try {
    const pdfjs  = await getPdfjsLib()
    const pdfBytes = toUint8(pdfBase64)
    const doc    = await pdfjs.getDocument({ data: pdfBytes }).promise
    const page   = await doc.getPage(1)
    const vp     = page.getViewport({ scale: 0.9 })
    const canvas = document.createElement('canvas')
    canvas.width = vp.width; canvas.height = vp.height
    const ctx = canvas.getContext('2d')
    if (!ctx) return ''
    await page.render({ canvasContext: ctx, viewport: vp }).promise
    return canvas.toDataURL('image/jpeg', 0.75)
  } catch {
    return ''
  }
}

// Remove white pixels from signature image → returns PNG Uint8Array
async function removeWhiteBg(dataUrl: string): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = img.width; canvas.height = img.height
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(img, 0, 0)
      const d = ctx.getImageData(0, 0, canvas.width, canvas.height)
      const data = d.data
      // 1) Blanco → transparente
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > 210 && data[i+1] > 210 && data[i+2] > 210) data[i+3] = 0
      }
      ctx.putImageData(d, 0, 0)
      // 2) Bounding box de los píxeles visibles, para recortar el margen
      //    transparente (si no, la firma queda "flotando" lejos del renglón al
      //    estamparla, porque la imagen original trae mucho espacio en blanco).
      let minX = canvas.width, minY = canvas.height, maxX = -1, maxY = -1
      for (let y = 0; y < canvas.height; y++) {
        for (let x = 0; x < canvas.width; x++) {
          if (data[(y * canvas.width + x) * 4 + 3] > 10) {
            if (x < minX) minX = x
            if (x > maxX) maxX = x
            if (y < minY) minY = y
            if (y > maxY) maxY = y
          }
        }
      }
      let out: HTMLCanvasElement = canvas
      if (maxX >= minX && maxY >= minY) {
        const pad = 2
        const cx = Math.max(0, minX - pad)
        const cy = Math.max(0, minY - pad)
        const cw = Math.min(canvas.width - 1, maxX + pad) - cx + 1
        const ch = Math.min(canvas.height - 1, maxY + pad) - cy + 1
        const cropped = document.createElement('canvas')
        cropped.width = cw; cropped.height = ch
        cropped.getContext('2d')!.drawImage(canvas, cx, cy, cw, ch, 0, 0, cw, ch)
        out = cropped
      }
      out.toBlob(b => {
        if (!b) { reject(new Error('canvas')); return }
        b.arrayBuffer().then(buf => resolve(new Uint8Array(buf)))
      }, 'image/png')
    }
    img.onerror = reject
    img.src = dataUrl
  })
}

// Month picker component (inline)
function MonthPicker({ anio, mes, onChange }: { anio: number; mes: number; onChange: (a: number, m: number) => void }) {
  function prev() { mes === 1 ? onChange(anio - 1, 12) : onChange(anio, mes - 1) }
  function next() { mes === 12 ? onChange(anio + 1, 1) : onChange(anio, mes + 1) }
  const now = new Date()
  const isNext = anio > now.getFullYear() || (anio === now.getFullYear() && mes >= now.getMonth() + 1)
  return (
    <div className="flex items-center gap-2">
      <button onClick={prev} className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-gray-100 cursor-pointer text-gray-500 text-lg">‹</button>
      <span className="text-sm font-semibold min-w-[120px] text-center">{MESES[mes - 1]} {anio}</span>
      <button onClick={next} disabled={isNext} className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-gray-100 cursor-pointer text-gray-500 text-lg disabled:opacity-30">›</button>
    </div>
  )
}

// Status badge
function StatusBadge({ status, errorMsg }: { status: ReciboProcesado['status']; errorMsg?: string }) {
  if (status === 'pending')   return <span className="text-[11px] font-semibold px-2 py-1 rounded-lg bg-gray-100 text-gray-500">Pendiente</span>
  if (status === 'uploading') return <span className="text-[11px] font-semibold px-2 py-1 rounded-lg bg-amber-50 text-amber-600 animate-pulse">Subiendo...</span>
  if (status === 'uploaded')  return <span className="text-[11px] font-semibold px-2 py-1 rounded-lg bg-emerald-50 text-emerald-700 flex items-center gap-1 w-fit"><IconCheck size={11} />Subido</span>
  return <span className="text-[11px] font-semibold px-2 py-1 rounded-lg bg-red-50 text-red-600 flex items-center gap-1 w-fit" title={errorMsg}><IconX size={11} />Error</span>
}

// ─── Employee View ─────────────────────────────────────────────────────────────

interface PagoEmpleada {
  anio: number
  mes: number
  total: number
  efectivo: number
  transferencia: number
}

interface BrutoMes { anio: number; mes: number; bruto: number }

function fmtPeso(n: number): string {
  return '$' + Math.round(n).toLocaleString('es-AR')
}

function fmtBruto(n: number): string {
  return '$' + Math.round(n).toLocaleString('es-AR')
}

const MESES_CORTOS = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic']

function HistorialChart({ data, visible }: { data: BrutoMes[]; visible: boolean }) {
  const [selected, setSelected] = useState<number | null>(null)
  const now = new Date()
  const curAnio = now.getFullYear()
  const curMes  = now.getMonth() + 1

  const cerrados = data
    .filter(d => !(d.anio === curAnio && d.mes === curMes))
    .sort((a, b) => a.anio !== b.anio ? a.anio - b.anio : a.mes - b.mes)
    .slice(-6)

  if (!cerrados.length) return null

  const maxBruto = Math.max(...cerrados.map(d => d.bruto))
  const activeIdx = selected ?? cerrados.length - 1
  const activeData = cerrados[activeIdx]

  return (
    <div className="bg-white rounded-xl border border-gray-200/60 px-4 pt-4 pb-3 mb-3">
      <p className="text-[11px] font-semibold text-[var(--text-sub)] mb-2">Historial de liquidaciones</p>

      {/* Info del mes seleccionado */}
      <div className="h-6 flex items-center justify-center mb-2">
        <span className="text-[12px] font-semibold text-[var(--primary)]">
          {MESES[activeData.mes - 1]} {activeData.anio} · {visible ? fmtBruto(activeData.bruto) : '$••••••'}
        </span>
      </div>

      {/* Barras */}
      <div className="flex items-end gap-1.5" style={{ height: 80 }}>
        {cerrados.map((d, idx) => {
          const h = maxBruto > 0 ? Math.max(Math.round((d.bruto / maxBruto) * 80), 4) : 4
          const isActive = idx === activeIdx
          return (
            <button
              key={`bar-${d.anio}-${d.mes}`}
              className={`flex-1 rounded-t-sm transition-colors cursor-pointer ${isActive ? 'bg-[var(--primary)]' : 'bg-indigo-200 active:bg-indigo-300'}`}
              style={{ height: h, alignSelf: 'flex-end' }}
              onClick={() => setSelected(idx)}
              aria-label={`${MESES[d.mes - 1]} ${d.anio}`}
            />
          )
        })}
      </div>

      {/* Labels de mes */}
      <div className="flex gap-1.5 mt-1.5">
        {cerrados.map((d, idx) => (
          <div key={`ml-${d.anio}-${d.mes}`} className="flex-1 text-center">
            <span className={`text-[9px] block leading-none ${idx === activeIdx ? 'text-[var(--primary)] font-semibold' : 'text-gray-400'}`}>{MESES_CORTOS[d.mes - 1]}</span>
            <span className={`text-[8px] block leading-none mt-0.5 ${idx === activeIdx ? 'text-[var(--primary)]' : 'text-gray-300'}`}>'{String(d.anio).slice(2)}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

const LS_MONTOS = 'liquidaciones_montos_visible'

export function EmployeeRecibosView({ user }: { user: SessionUser }) {
  const [recibos, setRecibos] = useState<ReciboDB[]>([])
  const [pagos,   setPagos]   = useState<PagoEmpleada[]>([])
  const [brutos,  setBrutos]  = useState<BrutoMes[]>([])
  const [loading, setLoading] = useState(true)
  const [viewer,  setViewer]  = useState<{ url: string; name: string } | null>(null)
  const [montosVisible, setMontosVisible] = useState(true)

  useEffect(() => {
    const stored = localStorage.getItem(LS_MONTOS)
    if (stored === 'false') setMontosVisible(false)
  }, [])

  useEffect(() => {
    Promise.all([
      fetch('/api/liquidador/recibos').then(r => r.json()),
      fetch('/api/liquidador/pagos').then(r => r.json()),
      fetch('/api/liquidador/bruto').then(r => r.json()).catch(() => []),
    ]).then(([rData, pData, bData]) => {
      setRecibos(Array.isArray(rData) ? (rData as ReciboDB[]).sort((a, b) => b.anio - a.anio || b.mes - a.mes) : [])
      setPagos(Array.isArray(pData) ? (pData as PagoEmpleada[]) : [])
      setBrutos(Array.isArray(bData) ? (bData as BrutoMes[]) : [])
    }).finally(() => setLoading(false))
  }, [])

  function toggleMontos() {
    const next = !montosVisible
    setMontosVisible(next)
    localStorage.setItem(LS_MONTOS, String(next))
  }

  if (loading) return <Spinner />

  // Build unified list of months from recibos + pagos.
  // Solo las últimas 3 liquidaciones CERRADAS: se excluye el mes en curso (no cerró)
  // y se recortan a 3 — si no, los pagos de meses viejos (ej. junio) se colaban en
  // la lista aunque no correspondieran mostrarse.
  const now = new Date()
  const curKey = `${now.getFullYear()}-${now.getMonth() + 1}`
  const keys = new Map<string, { anio: number; mes: number }>()
  recibos.forEach(r => keys.set(`${r.anio}-${r.mes}`, { anio: r.anio, mes: r.mes }))
  pagos.forEach(p => keys.set(`${p.anio}-${p.mes}`, { anio: p.anio, mes: p.mes }))
  const meses = Array.from(keys.values())
    .filter(m => `${m.anio}-${m.mes}` !== curKey)
    .sort((a, b) => b.anio - a.anio || b.mes - a.mes)
    .slice(0, 3)

  const reciboMap = new Map(recibos.map(r => [`${r.anio}-${r.mes}`, r]))
  const pagoMap   = new Map(pagos.map(p => [`${p.anio}-${p.mes}`, p]))
  const brutoMap  = new Map(brutos.map(b => [`${b.anio}-${b.mes}`, b.bruto]))
  // Quien cobra de bolsillo lo de la hoja Todas (ej. recepción: su neta es igual a la bruta, sin
  // efectivo ni transferencia): en todos los meses se muestra un solo monto, como liquidación neta
  const soloNeta = pagos.some(p => !p.efectivo && !p.transferencia && brutoMap.get(`${p.anio}-${p.mes}`) != null
    && Math.round(brutoMap.get(`${p.anio}-${p.mes}`)!) === Math.round(p.total))

  return (
    <div className="space-y-3 mt-4">
      <HistorialChart data={brutos} visible={montosVisible} />
      <div className="flex items-center justify-between">
        <p className="text-[13px] font-semibold text-[var(--text-sub)]">Mis liquidaciones</p>
        <button onClick={toggleMontos} className="p-1 text-gray-400 hover:text-gray-600 cursor-pointer transition-colors" aria-label="Mostrar/ocultar montos">
          {montosVisible ? <IconEye size={16} /> : <IconEyeOff size={16} />}
        </button>
      </div>
      {meses.length === 0 ? (
        <p className="text-[13px] text-[var(--text-sub)] text-center py-8">Sin liquidaciones disponibles</p>
      ) : meses.map(({ anio, mes }) => {
        const recibo = reciboMap.get(`${anio}-${mes}`)
        const bruto  = brutoMap.get(`${anio}-${mes}`)
        const pago   = pagoMap.get(`${anio}-${mes}`)
          ?? (soloNeta && bruto != null ? { anio, mes, total: bruto, efectivo: 0, transferencia: 0 } : undefined)
        return (
          <div key={`${anio}-${mes}`} className="w-full bg-white rounded-xl border border-gray-200/60 overflow-hidden">
            {recibo && recibo.storage_url.startsWith('http') ? (
              <button
                onClick={() => setViewer({ url: recibo.storage_url, name: recibo.nombre_archivo })}
                className="w-full p-3.5 flex items-center gap-3 hover:bg-gray-50 transition-colors cursor-pointer text-left">
                <div className="w-9 h-9 bg-gray-100 rounded-xl flex items-center justify-center shrink-0">
                  <IconFileText size={18} className="text-[var(--primary)]" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-[13px] font-semibold">{MESES[mes - 1]} {anio}</p>
                  <p className="text-[11px] text-gray-400 truncate">{recibo.nombre_archivo}</p>
                </div>
                <span className="text-[12px] font-semibold text-[var(--primary)] shrink-0">Ver recibo</span>
              </button>
            ) : (
              <div className="p-3.5 flex items-center gap-3">
                <div className="w-9 h-9 bg-gray-100 rounded-xl flex items-center justify-center shrink-0">
                  <IconFileText size={18} className="text-gray-300" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-[13px] font-semibold">{MESES[mes - 1]} {anio}</p>
                  <p className="text-[11px] text-gray-400">Recibo pendiente</p>
                </div>
              </div>
            )}
            {(pago || bruto != null) && (
              <div className="border-t border-gray-100 px-3.5 py-3 bg-gray-50/60 space-y-1.5">
                {/* Si la neta salió de la hoja Todas (ej. recepción) es el mismo monto: se muestra solo la neta */}
                {bruto != null && !(pago && Math.round(pago.total) === Math.round(bruto)) && (
                  <div className="flex items-center justify-between">
                    <span className="text-[12px] text-[var(--text-sub)]">Liquidación bruta</span>
                    <span className="text-[12px] font-medium text-[var(--text-main)]">
                      {montosVisible ? fmtPeso(bruto) : '$••••••'}
                    </span>
                  </div>
                )}
                {pago && (
                  <>
                    <div className="flex items-center justify-between">
                      <span className="text-[12px] font-semibold text-[var(--text-main)]">Liquidación neta (con descuentos)</span>
                      <span className="text-[13px] font-bold text-[var(--primary)]">
                        {montosVisible ? fmtPeso(pago.total) : '$••••••'}
                      </span>
                    </div>
                    {(pago.efectivo > 0 || pago.transferencia > 0) && montosVisible && (
                      <>
                        {pago.efectivo > 0 && (
                          <div className="flex items-center justify-between pl-3">
                            <span className="text-[11px] text-[var(--text-sub)]">· Efectivo</span>
                            <span className="text-[11px] font-medium text-[var(--text-main)]">{fmtPeso(pago.efectivo)}</span>
                          </div>
                        )}
                        {pago.transferencia > 0 && (
                          <div className="flex items-center justify-between pl-3">
                            <span className="text-[11px] text-[var(--text-sub)]">· Transferencia</span>
                            <span className="text-[11px] font-medium text-[var(--text-main)]">{fmtPeso(pago.transferencia)}</span>
                          </div>
                        )}
                      </>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        )
      })}
      {viewer && <FileViewer url={viewer.url} name={viewer.name} onClose={() => setViewer(null)} />}
    </div>
  )
}

// ─── Admin Recibos Tab ─────────────────────────────────────────────────────────

export function RecibosTab() {
  const now = new Date()
  const anio = now.getFullYear()
  const mes  = now.getMonth() + 1

  const [firma,      setFirma]      = useState<string | null>(null)
  const [pdfFile,    setPdfFile]    = useState<File | null>(null)
  const [procesando, setProcesando] = useState(false)
  const [progreso,   setProgreso]   = useState({ actual: 0, total: 0 })
  const [recibos,    setRecibos]    = useState<ReciboProcesado[]>([])
  const [subiendo,   setSubiendo]   = useState(false)
  const [editingIdx, setEditingIdx] = useState<number | null>(null)
  const [toast, setToast] = useState<{ msg: string; type: 'success' | 'error' } | null>(null)

  const showToast = (msg: string, type: 'success' | 'error' = 'success') => {
    setToast({ msg, type }); setTimeout(() => setToast(null), 3500)
  }

  // Cargar firma: localStorage como cache rápida, servidor como fuente de verdad
  useEffect(() => {
    const cached = localStorage.getItem(SIG_KEY)
    if (cached) setFirma(cached)
    fetch('/api/liquidador/firma')
      .then(r => r.json())
      .then(d => {
        if (d.dataUrl) {
          setFirma(d.dataUrl)
          localStorage.setItem(SIG_KEY, d.dataUrl)
        }
      })
      .catch(() => {})
  }, [])

  function handleFirma(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = ev => {
      const dataUrl = ev.target?.result as string
      localStorage.setItem(SIG_KEY, dataUrl)
      setFirma(dataUrl)
      // Guardar en servidor en segundo plano
      const fd = new FormData()
      fd.append('firma', file)
      fetch('/api/liquidador/firma', { method: 'POST', body: fd }).catch(() => {})
    }
    reader.readAsDataURL(file)
  }

  async function eliminarFirma() {
    localStorage.removeItem(SIG_KEY)
    setFirma(null)
    await fetch('/api/liquidador/firma', { method: 'DELETE' }).catch(() => {})
  }

  async function procesarPDF() {
    if (!pdfFile || !firma) return
    setProcesando(true)
    setRecibos([])
    setProgreso({ actual: 0, total: 0 })

    try {
      // 1. Importar pdf-lib (puro JS, funciona en browser/iOS sin problemas de servidor)
      const { PDFDocument } = await import('pdf-lib')

      // 2. Leer PDF y firma en paralelo
      const [rawBuf, sigBytes] = await Promise.all([
        pdfFile.arrayBuffer(),
        removeWhiteBg(firma),
      ])

      const srcDoc  = await PDFDocument.load(rawBuf)
      const numPages = srcDoc.getPageCount()
      setProgreso({ actual: 0, total: numPages })

      // 3. Extraer metadata: pdfjs (desktop) y servidor CID (iOS) en paralelo
      const [pdfjsMeta, serverMeta] = await Promise.all([
        extractPageMeta(pdfFile),
        (async (): Promise<PageMeta[]> => {
          try {
            const fdEx = new FormData()
            fdEx.append('pdf', pdfFile)
            const resEx = await fetch('/api/liquidador/recibos/extraer', { method: 'POST', body: fdEx })
            if (!resEx.ok) return []
            const d = await resEx.json()
            return Array.isArray(d.pages) ? d.pages : []
          } catch { return [] }
        })(),
      ])

      const fallbackMes = MESES[mes - 1]
      const anioStr     = String(anio)

      // 4. Firmar cada página directamente en el browser — pdf-lib es JS puro
      const results: ReciboProcesado[] = []

      for (let i = 0; i < numPages; i++) {
        const pageDoc    = await PDFDocument.create()
        const [copied]   = await pageDoc.copyPages(srcDoc, [i])
        pageDoc.addPage(copied)

        const page              = pageDoc.getPages()[0]
        const { width, height } = page.getSize()
        const sigImage          = await pageDoc.embedPng(sigBytes)
        const sigWidth          = width * 0.11
        const sigHeight         = sigWidth * (sigImage.height / sigImage.width)
        // Firma del EMPLEADOR: centrada sobre la etiqueta "Firma Empleador" detectada
        // en la página (robusto a cambios de formato), apoyada justo arriba del texto.
        // Si no se detectó la etiqueta (ej. pdfjs falló en iOS), fallback al formato
        // 2026 (centro ≈ 32.4% del ancho, ≈ 5.5% de alto desde abajo).
        const fm            = pdfjsMeta[i]
        const sigCenterFrac = fm?.firmaX != null ? fm.firmaX : 0.324
        const sigBottomFrac = fm?.firmaY != null ? fm.firmaY + 0.014 : 0.047
        page.drawImage(sigImage, {
          x: sigCenterFrac * width - sigWidth / 2,
          y: sigBottomFrac * height,
          width: sigWidth, height: sigHeight, opacity: 0.92,
        })

        const signedBytes  = await pageDoc.save()
        const pdfBase64    = uint8ToBase64(signedBytes)   // codificar acá, NO guardar Uint8Array en state

        const nombre = pdfjsMeta[i]?.nombre || serverMeta[i]?.nombre || ''
        const mesStr = pdfjsMeta[i]?.mesStr || serverMeta[i]?.mesStr || fallbackMes

        const nombreFormateado = nombre ? formatearNombrePDF(nombre) : ''
        const nombreArchivo    = `${nombreFormateado || `Pagina ${i + 1}`} Liquidacion ${mesStr}.pdf`

        results.push({
          pageIndex: i, nombreRaw: nombre, nombreFormateado,
          mesStr, anioStr, pdfBase64,
          previewUrl: '', status: 'pending', nombreArchivo,
        })

        setProgreso({ actual: i + 1, total: numPages })
      }

      setRecibos(results)

      // 5. Generar thumbnails uno por uno en el fondo
      for (let i = 0; i < results.length; i++) {
        const thumb = await renderThumbnail(results[i].pdfBase64)
        if (thumb) setRecibos(prev => prev.map((r, idx) => idx === i ? { ...r, previewUrl: thumb } : r))
      }
    } catch (e) {
      console.error('Error procesando PDF', e)
      showToast(e instanceof Error ? e.message : 'Error al procesar el PDF', 'error')
    } finally {
      setProcesando(false)
    }
  }

  function updateNombre(index: number, valor: string) {
    setRecibos(prev => prev.map((r, i) => {
      if (i !== index) return r
      const nombre = valor.trim()
      return { ...r, nombreEditado: nombre, nombreArchivo: buildNombreArchivo(nombre || `Pagina ${i + 1}`, r.mesStr) }
    }))
  }

  async function subirRecibo(index: number) {
    const recibo = recibos[index]
    if (!recibo || recibo.status === 'uploaded') return

    setRecibos(prev => prev.map((r, i) => i === index ? { ...r, status: 'uploading' } : r))

    try {
      // Usar el mes detectado en el PDF (mesStr) en vez del picker, para que se guarde en la carpeta correcta
      const mesPdf = recibo.mesStr ? MESES.indexOf(recibo.mesStr) + 1 : -1
      const mesUpload = mesPdf > 0 ? mesPdf : mes

      const base64 = recibo.pdfBase64
      if (!base64) throw new Error('PDF vacío')

      const r = await fetch('/api/liquidador/recibos/upload', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({
          base64,
          anio:           recibo.anioStr,
          mes:            String(mesUpload),
          nombre:         (recibo.nombreEditado ?? recibo.nombreFormateado) || `Pagina ${index + 1}`,
          nombre_archivo: recibo.nombreArchivo,
        }),
      })
      const d = await r.json()

      if (r.ok) {
        setRecibos(prev => prev.map((rec, i) => i === index ? { ...rec, status: 'uploaded', storageUrl: d.url } : rec))
      } else {
        setRecibos(prev => prev.map((rec, i) => i === index ? { ...rec, status: 'error', errorMsg: d.error } : rec))
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Error de red'
      console.error(`[subir ${index}] catch:`, msg)
      setRecibos(prev => prev.map((rec, i) => i === index ? { ...rec, status: 'error', errorMsg: msg } : rec))
    }
  }

  async function subirTodos() {
    setSubiendo(true)
    for (let i = 0; i < recibos.length; i++) {
      if (recibos[i].status === 'pending' || recibos[i].status === 'error') {
        await subirRecibo(i)
      }
    }
    setSubiendo(false)
    showToast('Proceso completado')
  }

  const pendientes = recibos.filter(r => r.status === 'pending' || r.status === 'error').length
  const subidos    = recibos.filter(r => r.status === 'uploaded').length
  const fileCls    = "w-full h-10 px-3 border border-[var(--border)] rounded-xl text-[13px] outline-none focus:border-[var(--primary)] bg-white"

  return (
    <div>
      {/* Setup section */}
      <div className="grid lg:grid-cols-2 gap-4 mb-5">

        {/* PDF Input */}
        <div>
          <p className="text-[12px] font-semibold text-[var(--text-sub)] mb-2">PDF de recibos (multi-página)</p>
          <label className={`flex items-center gap-2 cursor-pointer h-24 border-2 border-dashed rounded-xl transition-colors ${pdfFile ? 'border-[var(--primary)] bg-[var(--primary-light)]' : 'border-gray-200 hover:border-[var(--primary)] hover:bg-[var(--primary-light)]'}`}>
            <input type="file" accept=".pdf" className="hidden"
              onChange={e => setPdfFile(e.target.files?.[0] || null)} />
            <div className="w-full text-center">
              <IconFileText size={20} className={`mx-auto mb-1 ${pdfFile ? 'text-[var(--primary)]' : 'text-gray-300'}`} />
              <p className={`text-[12px] ${pdfFile ? 'font-semibold text-[var(--primary)]' : 'text-gray-400'}`}>
                {pdfFile ? pdfFile.name : 'PDF de la contadora'}
              </p>
              {pdfFile && (
                <p className="text-[11px] text-[var(--text-sub)]">{(pdfFile.size / 1024).toFixed(0)} KB</p>
              )}
            </div>
          </label>
        </div>

        {/* Signature Input */}
        <div>
          <p className="text-[12px] font-semibold text-[var(--text-sub)] mb-2">Firma del empleador</p>
          {firma ? (
            <div className="h-24 border-2 border-[var(--primary)] bg-[var(--primary-light)] rounded-xl flex items-center justify-between px-4">
              <img src={firma} alt="Firma" className="max-h-14 max-w-[120px] object-contain" style={{ background: 'transparent' }} />
              <div className="flex flex-col items-end gap-1.5 ml-2 shrink-0">
                <label className="text-[12px] text-[var(--text-sub)] hover:text-[var(--primary)] cursor-pointer">
                  Cambiar
                  <input type="file" accept="image/*" className="hidden" onChange={handleFirma} />
                </label>
                <button onClick={eliminarFirma}
                  className="text-[12px] text-red-400 hover:text-red-600 cursor-pointer">
                  Eliminar
                </button>
              </div>
            </div>
          ) : (
            <label className="flex items-center justify-center h-24 border-2 border-dashed border-gray-200 hover:border-[var(--primary)] hover:bg-[var(--primary-light)] rounded-xl cursor-pointer transition-colors">
              <input type="file" accept="image/*" className="hidden" onChange={handleFirma} />
              <div className="text-center">
                <IconPlus size={18} className="mx-auto text-gray-300 mb-1" />
                <p className="text-[12px] text-gray-400">Subir imagen de firma</p>
                <p className="text-[11px] text-gray-300">PNG / JPEG / WebP · se guarda localmente</p>
              </div>
            </label>
          )}
        </div>
      </div>

      {/* Process button */}
      {!procesando && recibos.length === 0 && (
        <Button
          disabled={!pdfFile || !firma}
          onClick={procesarPDF}
          icon={<IconFileText size={15} />}
          className="w-full lg:w-auto">
          Procesar PDF
        </Button>
      )}

      {/* Progress bar */}
      {procesando && (
        <div className="space-y-3">
          <div className="flex items-center gap-3">
            <Spinner size={20} inline />
            <span className="text-[13px] text-[var(--text-sub)]">
              Procesando recibos...
            </span>
          </div>
          <div className="w-full bg-gray-100 rounded-full h-2 overflow-hidden">
            <div className="h-2 rounded-full bg-[var(--primary)] animate-pulse w-full" />
          </div>
        </div>
      )}

      {/* Results */}
      {recibos.length > 0 && (
        <div>
          {/* Summary + actions */}
          <div className="flex items-center justify-between mb-4">
            <div>
              <p className="text-[13px] font-semibold">{recibos.length} recibos procesados</p>
              <p className="text-[11px] text-[var(--text-sub)]">{subidos} subidos · {pendientes} pendientes</p>
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" onClick={() => { setRecibos([]); setPdfFile(null) }}>
                Limpiar
              </Button>
              {pendientes > 0 && (
                <Button size="sm" loading={subiendo} onClick={subirTodos} icon={<IconCheck size={14} />}>
                  Subir todos ({pendientes})
                </Button>
              )}
            </div>
          </div>

          {/* Cards grid */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {recibos.map((r, i) => (
              <div key={i} className="bg-white rounded-xl border border-gray-200/60 overflow-hidden">
                {/* Preview */}
                {r.previewUrl ? (
                  <img src={r.previewUrl} alt={r.nombreFormateado}
                    className="w-full h-auto object-contain border-b border-gray-100"
                    style={{ maxHeight: 600 }} />
                ) : (
                  <div className="h-24 bg-gray-50 flex flex-col items-center justify-center gap-2 border-b border-gray-100">
                    <div className="w-4 h-4 border-2 border-[var(--primary)] border-t-transparent rounded-full animate-spin" />
                    <p className="text-[11px] text-gray-400">Generando vista previa...</p>
                  </div>
                )}
                {/* Info */}
                <div className="p-3 flex items-start gap-2">
                  <div className="flex-1 min-w-0">
                    {editingIdx === i ? (
                      <input
                        autoFocus
                        className="text-[13px] font-semibold w-full border-b border-[var(--primary)] outline-none bg-transparent pb-0.5 mb-0.5"
                        defaultValue={r.nombreEditado ?? r.nombreFormateado}
                        onBlur={e => { updateNombre(i, e.target.value); setEditingIdx(null) }}
                        onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                      />
                    ) : (
                      <button
                        onClick={() => r.status !== 'uploaded' && setEditingIdx(i)}
                        className={`text-[13px] font-semibold text-left w-full truncate block ${r.status !== 'uploaded' ? 'hover:text-[var(--primary)] cursor-text' : ''} transition-colors`}
                        title={r.status !== 'uploaded' ? 'Tocar para editar nombre' : undefined}
                      >
                        {(r.nombreEditado ?? r.nombreFormateado) || <span className="text-amber-500">Pagina {i + 1} — tocar para editar</span>}
                      </button>
                    )}
                    <p className="text-[11px] text-gray-400 truncate">{r.nombreArchivo}</p>
                    <div className="mt-1.5 flex items-center gap-2">
                      <StatusBadge status={r.status} errorMsg={r.errorMsg} />
                      {r.storageUrl && (
                        <a href={r.storageUrl} target="_blank" rel="noopener noreferrer"
                          className="text-[11px] text-[var(--primary)] hover:underline">
                          Ver PDF
                        </a>
                      )}
                    </div>
                    {r.errorMsg && (
                      <p className="text-[11px] text-red-500 mt-1 flex items-center gap-1">
                        <IconAlertCircle size={11} />{r.errorMsg}
                      </p>
                    )}
                  </div>
                  {(r.status === 'pending' || r.status === 'error') && !subiendo && (
                    <button onClick={() => subirRecibo(i)}
                      className="p-2 text-[var(--primary)] bg-[var(--primary-light)] hover:brightness-95 rounded-lg cursor-pointer shrink-0 mt-0.5"
                      title="Subir este recibo">
                      <IconCheck size={14} />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <Toast message={toast?.msg ?? ''} visible={!!toast} type={toast?.type ?? 'success'} />
    </div>
  )
}
