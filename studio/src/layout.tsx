// 可以拖的面板：每条分隔线都能拖，双击 = 收起/展开，大小记在这个浏览器里
import React, { useRef } from 'react';
import { create } from 'zustand';

type L = { sideW: number; split: number; inspW: number; tlH: number; exW: number; set: (p: Partial<Omit<L, 'set'>>) => void };
const KEY = 'rc.layout';
const DEF = { sideW: 196, split: 0.5, inspW: 320, tlH: 150, exW: 300 };
function load() { try { return { ...DEF, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return DEF; } }
export const useLayout = create<L>(set => ({
  ...load(),
  set: p => set(s => { const n = { ...s, ...p }; try { const { set: _, ...save } = n; localStorage.setItem(KEY, JSON.stringify(save)); } catch { } return n; }),
}));
export function resetLayout() { useLayout.getState().set(DEF); }

// dir 'x' = 竖线（左右拖），'y' = 横线（上下拖）；onMove 给出从按下开始移动了多少像素
export function Splitter({ dir, onStart, onMove, onDouble, title }: { dir: 'x' | 'y'; onStart?: () => void; onMove: (d: number) => void; onDouble?: () => void; title?: string }) {
  const s = useRef<number | null>(null);
  return (
    <div className={'splitter ' + dir} title={title || '拖动调整大小 · 双击收起/展开'}
      onPointerDown={e => { e.preventDefault(); (e.target as Element).setPointerCapture(e.pointerId); s.current = dir === 'x' ? e.clientX : e.clientY; onStart?.(); document.body.classList.add('dragging-' + dir); }}
      onPointerMove={e => { if (s.current == null) return; onMove((dir === 'x' ? e.clientX : e.clientY) - s.current); }}
      onPointerUp={() => { s.current = null; document.body.classList.remove('dragging-x', 'dragging-y'); }}
      onDoubleClick={onDouble} />
  );
}
// 拖动时用的小工具：记住按下时的值
export function useDrag(get: () => number, apply: (v: number) => void, min: number, max: number) {
  const base = useRef(0);
  return { onStart: () => { base.current = get(); }, onMove: (d: number) => apply(Math.max(min, Math.min(max, base.current + d))) };
}
