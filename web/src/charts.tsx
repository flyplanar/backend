import { useEffect, useRef, useState } from 'preact/hooks';

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry!.contentRect.width)));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

/** Round axis steps: 1, 2 or 5 times a power of ten. */
function niceTop(max: number): number {
  const power = 10 ** Math.floor(Math.log10(max || 1));
  return [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((n) => n * power).find((n) => n >= max) ?? max;
}

/** One measure along the flight. The shared cursor lines it up with the map and the other charts. */
export function Profile({ title, times, values, index, onIndex, format }: {
  title: string; times: number[]; values: (number | null)[]; index: number; onIndex: (index: number) => void; format: (value: number) => string;
}) {
  const { ref, width } = useWidth();
  const height = 124, top = 18, bottom = 6;
  const start = times[0]!, span = Math.max(1, times.at(-1)! - start);
  const max = niceTop(values.reduce<number>((m, v) => Math.max(m, v ?? 0), 0));
  const x = (time: number) => ((time - start) / span) * width;
  const y = (value: number) => top + (1 - Math.max(0, value) / max) * (height - top - bottom);

  // Two points per pixel are enough: keep the lowest and highest of each column.
  let line = '';
  if (width) {
    const columns = new Map<number, number[]>();
    values.forEach((value, i) => {
      const column = Math.round(x(times[i]!));
      const kept = columns.get(column);
      if (!kept) columns.set(column, [i]);
      else kept.push(i);
    });
    let open = false;
    for (const [column, indexes] of columns) {
      const known = indexes.map((i) => values[i]).filter((v): v is number => v != null);
      if (!known.length) { open = false; continue; }
      for (const value of new Set([Math.min(...known), Math.max(...known)])) {
        line += `${open ? 'L' : 'M'}${column} ${y(value).toFixed(1)}`;
        open = true;
      }
    }
  }
  const current = values[index];
  const move = (event: PointerEvent) => {
    const box = (event.currentTarget as Element).getBoundingClientRect();
    const time = start + Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * span;
    let low = 0, high = times.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (times[middle]! < time) low = middle + 1; else high = middle;
    }
    onIndex(low);
  };
  return (
    <figure class="profile">
      <figcaption><span>{title}</span><output>{current == null ? '' : format(current)}</output></figcaption>
      <div ref={ref}>
        <svg width={width} height={height} aria-hidden="true" onPointerMove={(e) => { if (e.pointerType === 'mouse' || e.buttons) move(e); }}
          onPointerDown={(e) => { (e.currentTarget as Element).setPointerCapture(e.pointerId); move(e); }}>
          <rect class="hit" width={width} height={height} />
          {[0, 0.5, 1].map((f) => <line key={f} class="grid" x1="0" x2={width} y1={y(max * f)} y2={y(max * f)} />)}
          <path class="series" d={line} />
          <text x="0" y={y(max) - 5}>{format(max)}</text>
          <line class="cursor" x1={x(times[index]!)} x2={x(times[index]!)} y1={top} y2={height} />
          {current == null ? null : <circle class="dot" cx={x(times[index]!)} cy={y(current)} r="4.5" />}
        </svg>
      </div>
    </figure>
  );
}

/** Columns of one measure. Each one says its value on hover and to screen readers through the table. */
export function Columns({ title, rows, unit }: { title: string; rows: { label: string; short: string; value: number }[]; unit: (n: number) => string }) {
  const [active, setActive] = useState<number | null>(null);
  const max = Math.max(1, ...rows.map((r) => r.value));
  const best = rows.findLastIndex((r) => r.value === max);
  const shown = active ?? best;
  return (
    <figure class="columns">
      <figcaption><span>{title}</span><output>{rows[shown] ? `${rows[shown].label}: ${unit(rows[shown].value)}` : ''}</output></figcaption>
      <div class="columns-plot" aria-hidden="true" onPointerLeave={() => setActive(null)}>
        {rows.map((row, i) => (
          <div key={row.label} class={shown === i ? 'column active' : 'column'} onPointerEnter={() => setActive(i)} onPointerDown={() => setActive(i)}>
            <div class="column-track"><div class="column-bar" style={{ height: `${(row.value / max) * 100}%` }} /></div>
            <span>{row.short}</span>
          </div>
        ))}
      </div>
      <table class="visually-hidden">
        <caption>{title}</caption>
        <tbody>{rows.map((row) => <tr key={row.label}><th scope="row">{row.label}</th><td>{unit(row.value)}</td></tr>)}</tbody>
      </table>
    </figure>
  );
}
