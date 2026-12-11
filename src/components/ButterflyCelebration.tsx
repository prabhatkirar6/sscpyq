import { useEffect, useState } from 'react';

interface ButterflyCelebrationProps {
  onComplete: () => void;
}

export function ButterflyCelebration({ onComplete }: ButterflyCelebrationProps) {
  const [active, setActive] = useState(true);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setActive(false);
      onComplete();
    }, 3800);
    return () => window.clearTimeout(timer);
  }, [onComplete]);

  if (!active) return null;

  const butterflies = Array.from({ length: 16 }).map((_, i) => ({
    id: i,
    left: `${Math.random() * 90 + 5}%`,
    top: `${Math.random() * 60 + 20}%`,
    delay: `${Math.random() * 0.8}s`,
    duration: `${Math.random() * 1.5 + 2}s`,
    color: i % 2 === 0 ? '#D9A6BC' : '#D8C9EC',
    scale: Math.random() * 0.6 + 0.7,
  }));

  return (
    <div className="fixed inset-0 z-50 pointer-events-none overflow-hidden flex items-center justify-center">
      <div className="absolute inset-0 bg-black/20 backdrop-blur-[2px] transition-opacity animate-fade-in" />
      <div className="relative w-full h-full max-w-4xl mx-auto">
        {butterflies.map((b) => (
          <div
            key={b.id}
            className="absolute animate-butterfly-fly"
            style={{
              left: b.left,
              top: b.top,
              animationDelay: b.delay,
              animationDuration: b.duration,
              transform: `scale(${b.scale})`,
            }}
          >
            <svg
              className="w-10 h-10 drop-shadow-md animate-wing-flutter"
              viewBox="0 0 24 24"
              fill={b.color}
              stroke="#827580"
              strokeWidth="0.5"
            >
              <path d="M12 12c-2-3-6-5-8-2s1 6 4 5c-3 2-6 5-3 7s6-1 7-4c1 3 4 6 7 4s-1-5-3-7c3 1 6-2 4-5s-6-1-8 2z" />
            </svg>
          </div>
        ))}
      </div>
    </div>
  );
}
