import React, { useState } from 'react';

interface LinePoint {
  label: string;
  /** null = sem dado no dia (a linha quebra; não vira zero) */
  value: number | null;
}

interface SimpleLineChartProps {
  data: LinePoint[];
  strokeColor?: string;
  fillColor?: string;
  height?: number;
  valueSuffix?: string;
  /** Nome do gráfico, lido por leitor de tela */
  title?: string;
}

export function SimpleLineChart({
  data,
  strokeColor = 'var(--cyan-500)',
  fillColor = 'rgba(6, 182, 212, 0.15)',
  height = 140,
  valueSuffix = '',
  title = 'Série diária',
}: SimpleLineChartProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  if (!data || data.length === 0) {
    return (
      <div style={{ height: `${height}px`, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-dim)', fontSize: 'var(--fs-md)' }}>
        Sem dados para exibir
      </div>
    );
  }

  const values = data.map((d) => d.value).filter((v): v is number => v != null);
  const maxValue = Math.max(...values, 1);
  const width = 500;
  const paddingX = 20;
  const paddingY = 16;
  const chartWidth = width - paddingX * 2;
  const chartHeight = height - paddingY * 2;

  const points = data.map((d, idx) => {
    const x = paddingX + (idx / Math.max(1, data.length - 1)) * chartWidth;
    const y = d.value == null ? null : height - paddingY - (d.value / maxValue) * chartHeight;
    return { x, y, label: d.label, value: d.value };
  });

  // Um trecho por sequência de dias com dado: dia sem dado quebra a linha
  const segments: Array<Array<{ x: number; y: number }>> = [];
  let cur: Array<{ x: number; y: number }> = [];
  for (const pt of points) {
    if (pt.y == null) {
      if (cur.length) segments.push(cur);
      cur = [];
    } else cur.push({ x: pt.x, y: pt.y });
  }
  if (cur.length) segments.push(cur);
  const pathD = segments.map((seg) => seg.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ')).join(' ');
  const areaD = segments
    .filter((seg) => seg.length > 1)
    .map((seg) => `${seg.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ')} L ${seg[seg.length - 1].x} ${height - paddingY} L ${seg[0].x} ${height - paddingY} Z`)
    .join(' ');
  const lastValue = [...data].reverse().find((d) => d.value != null)?.value ?? null;
  const fmt = (v: number) => `${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}${valueSuffix}`;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', width: '100%', position: 'relative' }}>
      <svg
        role="img"
        aria-label={`${title}: ${data.length} dias, de ${data[0].label} a ${data[data.length - 1].label}; máximo ${fmt(maxValue)}${lastValue != null ? `; último valor ${fmt(lastValue)}` : ''}`}
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: '100%', height: `${height}px`, overflow: 'visible' }}
      >
        <defs>
          <linearGradient id={`grad-${strokeColor.replace(/[^a-zA-Z0-9]/g, '')}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={strokeColor} stopOpacity="0.3" />
            <stop offset="100%" stopColor={strokeColor} stopOpacity="0.0" />
          </linearGradient>
        </defs>

        {/* Horizontal grid lines */}
        <line x1={paddingX} y1={paddingY} x2={width - paddingX} y2={paddingY} stroke="rgba(255,255,255,0.05)" strokeDasharray="3 3" />
        <line x1={paddingX} y1={height / 2} x2={width - paddingX} y2={height / 2} stroke="rgba(255,255,255,0.05)" strokeDasharray="3 3" />
        <line x1={paddingX} y1={height - paddingY} x2={width - paddingX} y2={height - paddingY} stroke="rgba(255,255,255,0.1)" />

        {/* Eixo: 0 e máximo */}
        <text x={2} y={paddingY + 4} fontSize="10" fill="rgba(255,255,255,0.45)">{fmt(maxValue)}</text>
        <text x={2} y={height - paddingY - 2} fontSize="10" fill="rgba(255,255,255,0.45)">{fmt(0)}</text>

        {/* Fill Area */}
        <path d={areaD} fill={`url(#grad-${strokeColor.replace(/[^a-zA-Z0-9]/g, '')})`} />

        {/* Stroke Line */}
        <path d={pathD} fill="none" stroke={strokeColor} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />

        {/* Interactive Points */}
        {points.map((pt, idx) => pt.y == null ? null : (
          <g key={idx}>
            <circle
              cx={pt.x}
              cy={pt.y}
              r={hoveredIdx === idx ? 5 : 3}
              fill={hoveredIdx === idx ? 'var(--white)' : strokeColor}
              stroke="#0f172a"
              strokeWidth="2"
              onMouseEnter={() => setHoveredIdx(idx)}
              onMouseLeave={() => setHoveredIdx(null)}
              style={{ cursor: 'pointer', transition: 'all 0.15s ease' }}
            />
          </g>
        ))}
      </svg>

      {/* Hover Info */}
      {hoveredIdx !== null && (
        <div
          style={{
            position: 'absolute',
            top: '8px',
            right: '12px',
            background: 'rgba(0, 0, 0, 0.85)',
            border: '1px solid var(--border-subtle)',
            padding: '4px 10px',
            borderRadius: 'var(--radius-sm)',
            fontSize: 'var(--fs-xs)',
            color: 'var(--white)',
            display: 'flex',
            gap: 'var(--space-2)',
          }}
        >
          <span style={{ color: 'var(--text-dim)' }}>{points[hoveredIdx].label}:</span>
          <strong style={{ color: strokeColor }}>
            {points[hoveredIdx].value == null ? 'sem dado' : fmt(points[hoveredIdx].value!)}
          </strong>
        </div>
      )}

      {/* Axis Labels */}
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', padding: `0 ${paddingX}px` }}>
        {data.map((item, idx) => {
          const showLabel = data.length <= 14 || idx % 2 === 0 || idx === data.length - 1;
          return (
            <span key={idx} style={{ opacity: showLabel ? 1 : 0 }}>
              {item.label}
            </span>
          );
        })}
      </div>
    </div>
  );
}
