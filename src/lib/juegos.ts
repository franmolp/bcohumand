// El Wordle (menú Juegos y card del inicio) deja de estar desde esta fecha, inclusive (hora Argentina)
export const JUEGOS_HASTA = '2026-12-31'

export function juegosActivos(ahora = new Date()) {
  const hoyAR = ahora.toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' })
  return hoyAR < JUEGOS_HASTA
}
