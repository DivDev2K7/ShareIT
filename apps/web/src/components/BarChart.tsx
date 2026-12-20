export type BarDatum = {
  label: string;
  value: number;
};

export function BarChart({ title, data }: { title: string; data: BarDatum[] }) {
  const maxValue = Math.max(1, ...data.map((d) => d.value));
  const width = 560;
  const height = 160;
  const padBottom = 24;
  const plotHeight = height - padBottom - 8;
  const count = Math.max(1, data.length);
  const slotWidth = width / count;
  const barWidth = Math.max(4, Math.min(28, slotWidth * 0.6));

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-slate-900">{title}</h2>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="mt-3 h-40 w-full"
        role="img"
        aria-label={title}
      >
        <line
          x1="0"
          y1={height - padBottom}
          x2={width}
          y2={height - padBottom}
          stroke="#e2e8f0"
          strokeWidth="1"
        />
        {data.map((d, i) => {
          const barHeight = d.value > 0 ? Math.max(4, (d.value / maxValue) * plotHeight) : 2;
          const x = i * slotWidth + (slotWidth - barWidth) / 2;
          const y = height - padBottom - barHeight;
          const showLabel = count <= 7 || i % 5 === 0 || i === count - 1;

          return (
            <g key={d.label}>
              <rect
                x={x}
                y={y}
                width={barWidth}
                height={barHeight}
                rx="3"
                className={d.value > 0 ? 'fill-accent' : 'fill-slate-200'}
              >
                <title>{`${d.label}: ${d.value}`}</title>
              </rect>
              {showLabel && (
                <text
                  x={x + barWidth / 2}
                  y={height - 6}
                  textAnchor="middle"
                  fontSize="10"
                  fill="#64748b"
                >
                  {d.label.slice(5)}
                </text>
              )}
            </g>
          );
        })}
      </svg>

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
