export type BarDatum = {
  label: string;
  value: number;
};

export function BarChart({ title, data }: { title: string; data: BarDatum[] }) {
  const maxValue = Math.max(1, ...data.map((d) => d.value));
  const width = 560;
  const height = 136;
  const plotHeight = height - 8;
  const count = Math.max(1, data.length);
  const slotWidth = width / count;
  const barWidth = Math.max(4, Math.min(28, slotWidth * 0.6));

  const tickIndices = new Set<number>();
  if (count <= 7) {
    for (let i = 0; i < count; i++) {
      tickIndices.add(i);
    }
  } else {
    const steps = 4;
    for (let s = 0; s <= steps; s++) {
      tickIndices.add(Math.round((s * (count - 1)) / steps));
    }
  }

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-slate-900">{title}</h2>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="mt-3 h-36 w-full"
        role="img"
        aria-label={title}
      >
        <line x1="0" y1={height - 1} x2={width} y2={height - 1} stroke="#e2e8f0" strokeWidth="1" />
        {data.map((d, i) => {
          const barHeight = d.value > 0 ? Math.max(4, (d.value / maxValue) * plotHeight) : 2;
          const x = i * slotWidth + (slotWidth - barWidth) / 2;
          const y = height - 1 - barHeight;

          return (
            <rect
              key={d.label}
              x={x}
              y={y}
              width={barWidth}
              height={barHeight}
              rx="3"
              className={d.value > 0 ? 'fill-accent' : 'fill-slate-200'}
            >
              <title>{`${d.label}: ${d.value}`}</title>
            </rect>
          );
        })}
      </svg>

      <div className="relative mt-2 h-4 w-full text-xs text-slate-600">
        {data.map((d, i) => {
          if (!tickIndices.has(i)) return null;
          const style =
            i === 0
              ? { left: '0%' }
              : i === count - 1
                ? { right: '0%' }
                : { left: `${((i + 0.5) / count) * 100}%`, transform: 'translateX(-50%)' };

          return (
            <span key={d.label} style={style} className="absolute top-0 whitespace-nowrap">
              {d.label.slice(5)}
            </span>
          );
        })}
      </div>

      <table className="sr-only">
        <caption>{title}</caption>
        <thead>
          <tr>
            <th>Date</th>
            <th>Count</th>
          </tr>
        </thead>
        <tbody>
          {data.map((d) => (
            <tr key={d.label}>
              <td>{d.label}</td>
              <td>{d.value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
