import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { crearNotificacion, crearNotificaciones, getAdminIds } from '@/lib/notificaciones'
import { DEFAULT_CONFIG } from './config/route'
import { periodoLimites, periodoDeFecha, diaInicio, CierresMap } from '@/lib/adelantos'

function nextMonthStr(mes: string): string {
  const [y, m] = mes.split('-').map(Number)
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
}

async function getCierres(): Promise<CierresMap> {
  const { data } = await supabaseAdmin
    .from('configuracion')
    .select('valor')
    .eq('clave', 'adelantos_cierres')
    .maybeSingle()
  const v = data?.valor
  return (v && typeof v === 'object') ? (v as CierresMap) : {}
}

async function getConfig() {
  const { data } = await supabaseAdmin
    .from('configuracion')
    .select('valor')
    .eq('clave', 'adelantos_config')
    .maybeSingle()
  return (data?.valor as typeof DEFAULT_CONFIG) ?? DEFAULT_CONFIG
}

export async function GET(req: NextRequest) {
  const session = await getSession()
  if (!session) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })

  const isAdmin = session.rol === 'admin' || session.rol === 'Admin'
  const { searchParams } = new URL(req.url)
  const mes = searchParams.get('mes')
  const estado = searchParams.get('estado')

  let query = supabaseAdmin.from('adelantos').select('*')

  if (!isAdmin) {
    query = query.eq('usuario_id', session.id)
  } else {
    if (mes) {
      const cierres = await getCierres()
      const { desde, hasta } = periodoLimites(mes, cierres)
      query = query.gte('created_at', desde).lt('created_at', hasta)
    }
    if (estado) {
      query = query.eq('estado', estado)
    }
  }

  const { data, error } = await query.order('created_at', { ascending: false })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  // Admin: se suma el CBU/Alias del perfil de cada persona, para saber a qué cuenta mandar el adelanto
  if (isAdmin && data?.length) {
    const ids = [...new Set(data.map(a => a.usuario_id).filter(Boolean))]
    const { data: us } = await supabaseAdmin.from('usuarios').select('id, cbu_alias').in('id', ids)
    const cbu = new Map((us ?? []).map((u: { id: string; cbu_alias: string | null }) => [u.id, u.cbu_alias]))
    return NextResponse.json(data.map(a => ({ ...a, cbu_alias: cbu.get(a.usuario_id) ?? null })))
  }
  return NextResponse.json(data ?? [])
}

export async function POST(req: NextRequest) {
  const session = await getSession()
  if (!session) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })

  const isAdmin = session.rol === 'admin' || session.rol === 'Admin'
  const body = await req.json()

  const isEncargada = session.rol === 'Encargada'
  if (isAdmin || isEncargada) {
    const { usuario_id, empleado_nombre, monto, comentario_admin, tipo, fecha, concepto } = body
    if (!usuario_id || !empleado_nombre) {
      return NextResponse.json({ error: 'Faltan datos' }, { status: 400 })
    }

    let montoFinal: number
    let tipoFinal: 'efectivo' | 'servicio'
    let nota: string | null

    if (!isAdmin) {
      // La encargada SOLO puede registrar remera/buzo, y con el precio configurado
      // (no elige el monto). El precio se resuelve en el servidor, no se confía en el front.
      const cfg = await getConfig()
      if (concepto === 'remera') { montoFinal = cfg.precio_remera ?? DEFAULT_CONFIG.precio_remera; nota = 'Remera' }
      else if (concepto === 'buzo') { montoFinal = cfg.precio_buzo ?? DEFAULT_CONFIG.precio_buzo; nota = 'Buzo' }
      else return NextResponse.json({ error: 'Solo podés registrar remeras o buzos' }, { status: 403 })
      tipoFinal = 'servicio'
    } else {
      if (!monto) return NextResponse.json({ error: 'Faltan datos' }, { status: 400 })
      montoFinal = Number(monto)
      // Tipo 'servicio' (remera/buzo/consumo) no cuenta contra el límite de adelantos
      // en efectivo de la empleada. Cualquier otro valor = efectivo.
      tipoFinal = tipo === 'servicio' ? 'servicio' : 'efectivo'
      nota = comentario_admin || null
    }

    // La fecha es SOLO informativa (de cuándo es la prenda): el descuento siempre se
    // aplica en el período en curso, así que created_at queda en "ahora". La fecha se
    // agrega a la nota para que se sepa de cuándo es el descuento.
    let notaFinal = nota
    if (typeof fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
      const [yy, mm, dd] = fecha.split('-')
      notaFinal = [nota, `${Number(dd)}/${Number(mm)}/${yy}`].filter(Boolean).join(' · ')
    }

    const { data, error } = await supabaseAdmin
      .from('adelantos')
      .insert({
        usuario_id,
        empleado_nombre,
        monto: montoFinal,
        monto_aprobado: montoFinal,
        estado: 'approved',
        tipo: tipoFinal,
        comentario_admin: notaFinal || null,
        aprobado_por: session.id,
        creado_por_admin: true,
        fecha_respuesta: new Date().toISOString(),
      })
      .select()
      .single()

    if (error) return NextResponse.json({ error: error.message }, { status: 500 })

    await crearNotificacion({
      usuario_id,
      titulo: 'Se registró un adelanto',
      mensaje: `$${montoFinal.toLocaleString('es-AR')}${notaFinal ? ` · ${notaFinal}` : ''}`,
      tipo: 'adelanto_aprobado',
    })

    return NextResponse.json(data, { status: 201 })
  }

  // Employee request
  const config = await getConfig()
  const cierres = await getCierres()
  const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Argentina/Buenos_Aires' }))
  const day = now.getDate()
  const month = now.getMonth() + 1
  const year = now.getFullYear()
  // Período activo según el día de cierre (editable por período).
  const periodoMes = periodoDeFecha(now, cierres)
  const { desde: periodoDesde, hasta: periodoHasta } = periodoLimites(periodoMes, cierres)
  const monto = Number(body.monto)

  // Solo aplica el umbral si estamos en la parte principal del período (desde el
  // día en que arranca el período de este mes). Los días previos son la "cola"
  // del período anterior: el umbral ya se cumplió el mes pasado.
  const inicioEsteMes = diaInicio(`${year}-${String(month).padStart(2, '0')}`, cierres)
  if (day >= inicioEsteMes && day < config.dia_habilitacion) {
    return NextResponse.json(
      { error: `Los adelantos se habilitan a partir del día ${config.dia_habilitacion} de cada mes` },
      { status: 400 }
    )
  }
  if (!monto || monto <= 0) return NextResponse.json({ error: 'Monto inválido' }, { status: 400 })
  if (monto < config.monto_minimo) {
    return NextResponse.json({ error: `El monto mínimo es $${config.monto_minimo.toLocaleString('es-AR')}` }, { status: 400 })
  }
  const { data: existing } = await supabaseAdmin
    .from('adelantos')
    .select('id, monto')
    .eq('usuario_id', session.id)
    .eq('tipo', 'efectivo')
    .neq('estado', 'rejected')
    .gte('created_at', periodoDesde)
    .lt('created_at', periodoHasta)

  if ((existing?.length ?? 0) >= config.max_por_mes) {
    return NextResponse.json(
      { error: `Ya alcanzaste el límite de ${config.max_por_mes} adelanto${config.max_por_mes !== 1 ? 's' : ''} por mes` },
      { status: 400 }
    )
  }

  const totalExistente = (existing ?? []).reduce((s, a) => s + Number(a.monto), 0)
  if (totalExistente + monto > config.monto_maximo) {
    return NextResponse.json(
      { error: `El límite mensual es $${config.monto_maximo.toLocaleString('es-AR')}. Ya tenés $${totalExistente.toLocaleString('es-AR')} solicitados este mes` },
      { status: 400 }
    )
  }

  const { data, error } = await supabaseAdmin
    .from('adelantos')
    .insert({
      usuario_id: session.id,
      empleado_nombre: session.nombre,
      monto,
      estado: 'pending',
      comentario_empleado: body.comentario_empleado || null,
      creado_por_admin: false,
    })
    .select()
    .single()

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const adminIds = await getAdminIds()
  const { data: perfil } = await supabaseAdmin.from('usuarios').select('cbu_alias').eq('id', session.id).maybeSingle()
  const cbu = (perfil as { cbu_alias?: string | null } | null)?.cbu_alias
  await crearNotificaciones(adminIds, {
    titulo: `Adelanto solicitado — ${session.nombre}`,
    mensaje: `$${monto.toLocaleString('es-AR')} · ${cbu ? `CBU/Alias: ${cbu}` : 'Sin CBU/Alias cargado'}${body.comentario_empleado ? ` · ${body.comentario_empleado}` : ''}`,
    tipo: 'adelanto_solicitado',
  })

  return NextResponse.json(data, { status: 201 })
}

export async function PATCH(req: NextRequest) {
  const session = await getSession()
  if (!session) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  const isAdmin = session.rol === 'admin' || session.rol === 'Admin'
  if (!isAdmin) return NextResponse.json({ error: 'Sin permiso' }, { status: 403 })

  const { id, estado, monto_aprobado, comentario_admin } = await req.json()
  if (!id || !estado) return NextResponse.json({ error: 'Faltan datos' }, { status: 400 })

  const { data: adelanto } = await supabaseAdmin
    .from('adelantos')
    .select('usuario_id, monto')
    .eq('id', id)
    .single()

  if (!adelanto) return NextResponse.json({ error: 'No encontrado' }, { status: 404 })

  const montoFinal = estado === 'approved' ? Number(monto_aprobado ?? adelanto.monto) : null

  const { error } = await supabaseAdmin
    .from('adelantos')
    .update({
      estado,
      monto_aprobado: montoFinal,
      comentario_admin: comentario_admin || null,
      aprobado_por: session.id,
      fecha_respuesta: new Date().toISOString(),
    })
    .eq('id', id)

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const partes = [
    montoFinal ? `$${montoFinal.toLocaleString('es-AR')}` : '',
    comentario_admin || '',
  ].filter(Boolean).join(' · ')

  await crearNotificacion({
    usuario_id: adelanto.usuario_id,
    titulo: estado === 'approved' ? 'Tu adelanto fue aprobado' : 'Tu adelanto fue rechazado',
    mensaje: partes,
    tipo: estado === 'approved' ? 'adelanto_aprobado' : 'adelanto_rechazado',
  })

  return NextResponse.json({ ok: true })
}

export async function DELETE(req: NextRequest) {
  const session = await getSession()
  if (!session) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })

  const isAdmin = session.rol === 'admin' || session.rol === 'Admin'
  const { searchParams } = new URL(req.url)
  const id = searchParams.get('id')
  if (!id) return NextResponse.json({ error: 'Falta id' }, { status: 400 })

  const { data: adelanto } = await supabaseAdmin
    .from('adelantos')
    .select('usuario_id, estado')
    .eq('id', id)
    .single()

  if (!adelanto) return NextResponse.json({ error: 'No encontrado' }, { status: 404 })

  if (!isAdmin) {
    if (adelanto.usuario_id !== session.id)
      return NextResponse.json({ error: 'Sin permiso' }, { status: 403 })
    if (adelanto.estado !== 'pending')
      return NextResponse.json({ error: 'Solo podés cancelar adelantos pendientes' }, { status: 400 })
  }

  const { error } = await supabaseAdmin.from('adelantos').delete().eq('id', id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
