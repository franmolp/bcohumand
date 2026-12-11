'use client'

import { useEffect, useState } from 'react'

// ─── Decoración navideña en el inicio ─────────────────────────────────────────
// Una guirnalda de pino con lucecitas y bolitas arriba del inicio, con "Felices fiestas".
// Va dentro de la página (no flota encima): nunca tapa títulos ni botones.
// Se ve hasta el 31/12/2026 a las 00:00 (hora argentina) y después desaparece sola.
// Todo dibujado en SVG (sin emojis). Respeta "reducir movimiento".
const FIN = Date.parse('2026-12-31T00:00:00-03:00')

// Colores de BCO Humand (violeta) con dorado, blanco y verde pino
const BOLAS = ['#667eea', '#ffffff', '#d9a441', '#764ba2', '#2f8f5b']

function Tramo({ i }: { i: number }) {
  const largo = i % 2 ? 10 : 2, color = BOLAS[i % BOLAS.length]
  return (
    <svg width="110" height="58" viewBox="0 0 125 66" className="shrink-0 overflow-visible">
      <path d="M0 6 Q 62.5 32 125 6" fill="none" stroke="#2f8f5b" strokeWidth="9" strokeLinecap="round" />
      <path d="M0 6 Q 62.5 32 125 6" fill="none" stroke="#3fae6f" strokeWidth="4" strokeDasharray="3 5" />
      <circle cx="27" cy="16" r="3.2" fill="#ffd166" className="hn-luz" style={{ animationDelay: `${(i % 4) * .4}s` }} />
      <circle cx="98" cy="16" r="3.2" fill="#c4b5fd" className="hn-luz" style={{ animationDelay: `${(i % 3) * .5 + .3}s` }} />
      <g className="hn-bola" style={{ transformOrigin: '62.5px 19px', animationDelay: `${(i % 5) * .35}s` }}>
        <line x1="62.5" y1="19" x2="62.5" y2={26 + largo} stroke="#d9a441" strokeWidth="1.5" />
        <svg x={62.5 - 11} y={24 + largo} width="22" height="28.6" viewBox="0 0 40 52" overflow="visible">
          <rect x="15" y="0" width="10" height="7" rx="2" fill="#d9a441" />
          <circle cx="20" cy="30" r="17" fill={color} stroke={color === '#ffffff' ? '#c4b5fd' : 'none'} strokeWidth="1.5" />
          <path d="M8 26c8 4 16 4 24 0" stroke="#fff" strokeOpacity=".7" strokeWidth="2.2" fill="none" />
          <circle cx="13" cy="22" r="3.2" fill="#fff" fillOpacity=".55" />
        </svg>
      </g>
    </svg>
  )
}

export default function Navidad() {
  const [on, setOn] = useState(false)
  useEffect(() => { const t = setTimeout(() => setOn(Date.now() < FIN), 0); return () => clearTimeout(t) }, [])
  if (!on) return null
  return (
    <div aria-hidden className="relative -mx-4 lg:-mx-8 lg:-mt-8 mb-3 h-[64px] overflow-hidden pointer-events-none select-none">
      <style>{`
        @keyframes hn-vaiven { 0%,100% { transform: rotate(-4deg) } 50% { transform: rotate(4deg) } }
        @keyframes hn-titila { 0%,100% { opacity: 1 } 50% { opacity: .45 } }
        .hn-bola { animation: hn-vaiven 3.2s ease-in-out infinite; }
        .hn-luz { animation: hn-titila 2.4s ease-in-out infinite; }
        @media (prefers-reduced-motion: reduce) { .hn-bola, .hn-luz { animation: none } }
      `}</style>
      <div className="flex">{Array.from({ length: 24 }, (_, i) => <Tramo key={i} i={i} />)}</div>
      <span className="absolute right-4 lg:right-6 bottom-1 inline-flex items-center gap-1.5 h-7 px-3 rounded-full bg-white text-[12.5px] font-bold text-[#764ba2] shadow-sm">
        <svg width="13" height="13" viewBox="0 0 24 24"><path d="M12 2l2.9 6.3 6.9.7-5.2 4.6 1.5 6.8L12 17l-6.1 3.4 1.5-6.8L2.2 9l6.9-.7z" fill="#d9a441" /></svg>
        Felices fiestas
      </span>
    </div>
  )
}
