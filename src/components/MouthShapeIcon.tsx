import type { PuppetMouthShape } from '../types/rig';

interface MouthShapeIconProps {
  shape: PuppetMouthShape;
  active?: boolean;
}

export function MouthShapeIcon({ shape, active }: MouthShapeIconProps) {
  const stroke = active ? '#f59e0b' : '#cbd5e1';
  const teeth = '#f1ece1';
  const cavity = '#1a0a0d';

  return (
    <svg viewBox="0 0 64 36" className="w-full h-7" aria-hidden="true">
      {shape === 'closed' && (
        <path
          d="M 10 18 Q 32 21 54 18"
          fill="none"
          stroke={stroke}
          strokeWidth="2.8"
          strokeLinecap="round"
        />
      )}
      {shape === 'small' && (
        <>
          <path d="M 16 18 Q 32 10 48 18 Q 32 27 16 18 Z" fill={cavity} stroke={stroke} strokeWidth="2.2" />
          <path d="M 22 14.5 Q 32 13 42 14.5 L 40 17 Q 32 16 24 17 Z" fill={teeth} />
        </>
      )}
      {shape === 'open' && (
        <>
          <path d="M 12 14 Q 32 5 52 14 Q 48 32 32 32 Q 16 32 12 14 Z" fill={cavity} stroke={stroke} strokeWidth="2.2" />
          <path d="M 18 11 Q 32 8.5 46 11 L 44 15.5 Q 32 13.5 20 15.5 Z" fill={teeth} />
          <path d="M 21 27 Q 32 29 43 27 L 42 23.5 Q 32 25 22 23.5 Z" fill={teeth} opacity="0.92" />
        </>
      )}
      {shape === 'wide' && (
        <>
          <path d="M 6 18 Q 32 8 58 18 Q 32 29 6 18 Z" fill={cavity} stroke={stroke} strokeWidth="2.2" />
          <path d="M 14 14.2 Q 32 11.2 50 14.2 L 48 17.8 Q 32 15.5 16 17.8 Z" fill={teeth} />
          <path d="M 17 22 Q 32 24 47 22 L 46 19.5 Q 32 21 18 19.5 Z" fill={teeth} opacity="0.9" />
        </>
      )}
      {shape === 'O' && (
        <>
          <ellipse cx="32" cy="18" rx="11.5" ry="11.5" fill={cavity} stroke={stroke} strokeWidth="2.3" />
          <path d="M 24 10.5 Q 32 8.5 40 10.5 L 38.5 14 Q 32 12.5 25.5 14 Z" fill={teeth} opacity="0.88" />
        </>
      )}
      {shape === 'teeth' && (
        <>
          <path d="M 10 17 Q 32 9 54 17 Q 32 26 10 17 Z" fill={cavity} stroke={stroke} strokeWidth="2.2" />
          <path d="M 14 13.5 Q 32 11.2 50 13.5 L 49 17.2 L 15 17.2 Z" fill={teeth} />
          <path d="M 15 17.8 L 49 17.8 L 48 21.2 Q 32 22.8 16 21.2 Z" fill={teeth} opacity="0.95" />
          <line x1="15" y1="17.5" x2="49" y2="17.5" stroke={cavity} strokeWidth="1" />
        </>
      )}
    </svg>
  );
}
