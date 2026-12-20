import { useMemo } from 'react';

const ARTWORKS = ['bg-art-0', 'bg-art-1', 'bg-art-2'] as const;

let visitIndex: number | null = null;

function getVisitArtwork(): string {
  if (visitIndex === null) {
    visitIndex = Math.floor(Math.random() * ARTWORKS.length);
  }
  return ARTWORKS[visitIndex]!;
}

export function Background() {
  const artworkClass = useMemo(() => getVisitArtwork(), []);

  return (
    <div aria-hidden="true" className="fixed inset-0 -z-10 overflow-hidden bg-slate-950">
      <div className={`bg-drift absolute -inset-8 ${artworkClass}`} />
      <svg
        className="absolute inset-0 h-full w-full opacity-20"
        viewBox="0 0 1440 900"
        preserveAspectRatio="xMidYMid slice"
        fill="none"
      >
        <circle cx="1120" cy="240" r="260" stroke="white" strokeWidth="1.5" />
        <circle cx="1120" cy="240" r="180" stroke="white" strokeWidth="1" strokeDasharray="8 8" />
        <circle cx="280" cy="720" r="320" stroke="white" strokeWidth="1.5" />
      </svg>
    </div>
  );
}
