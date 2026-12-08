// CBU/Alias prolijo: sin espacios de más y, si es un alias (tiene letras), todo en mayúsculas
export const normalizarCbu = (v: unknown) => String(v ?? '').trim().replace(/\s+/g, ' ').toLocaleUpperCase('es-AR')
