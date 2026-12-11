import { requireAuth } from '@/lib/auth'
import AdminDashboard from './admin'
import EmpleadoDashboard from './empleado'
import Flores from '@/components/Flores'
import Navidad from '@/components/Navidad'

export default async function DashboardPage() {
  const session = await requireAuth()
  const isAdmin = session.rol === 'admin' || session.rol === 'Admin'
  const isHR    = session.rol === 'HR'
  return (
    <>
      <Flores />
      {/* Navidad: guirnalda arriba del inicio hasta el 31/12 (se apaga sola) */}
      <Navidad />
      {(isAdmin || isHR) ? <AdminDashboard session={session} /> : <EmpleadoDashboard session={session} />}
    </>
  )
}
