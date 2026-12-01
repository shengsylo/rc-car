// LinkHub：LotionHub desklink 的本地替身（桌面小屏 demo）。局域网 :8095，在这里开关
import React, { useState } from 'react';
import { useStore, toast } from '../store';
import { act } from '../api';

export function HubCard() {
  const h = useStore(s => s.st?.hub);
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState(false);
  const [url, setUrl] = useState('');
  if (!h) return null;
  const toggle = async () => { setBusy(true); const r = await act(h.running ? 'hubStop' : 'hubStart'); setBusy(false); if (r) toast(h.running ? 'LinkHub 关了' : 'LinkHub 开了'); };
  const online = h.devices.filter(d => d.online).length;
  return (
    <div className={'card drive ' + (h.running ? 'on' : 'off')}>
      <div className="drive-row">
        <span className={'lamp' + (h.running ? ' on' : '')} />
        <div className="grow">
          <b>LinkHub</b> <span className="mono dim">:{h.port}</span> <span className="small dim">桌面小屏 demo（LotionHub 的替身）</span>
          <div className="small dim">{h.running ? `开着 · 设备 ${h.devices.length} 台（在线 ${online}）· 一对 ${h.links} · 固件 ${h.firmware} 版` : '关着：小屏会显示「连不上」。'}</div>
        </div>
        <button className={h.running ? 'danger' : 'primary'} disabled={busy} onClick={toggle}>{busy ? '…' : h.running ? '关' : '开'}</button>
      </div>
      {h.error && <div className="err small">{h.error}</div>}
      {h.running && <div className="small">控制台（认领、连成一对、勿扰、发布固件）：<a href={h.console} target="_blank" rel="noreferrer"><code className="mono">{h.console}</code></a></div>}
      {h.running && h.sim.length > 0 && <div className="small">手机当「他」那台（同一个 WiFi）：{h.sim.map(u => <code key={u} className="mono">{u}</code>)}</div>}
      {h.devices.length > 0 && <div className="small">{h.devices.map(d => <span key={d.id} className="mono" style={{ marginRight: 12 }}><span style={{ color: d.online ? 'var(--ok, #4ade80)' : '#777' }}>●</span> {d.name || d.id} <span className="dim">{d.model} {d.fw}</span></span>)}</div>}
      <div className="small dim">小屏连：<code className="mono">{h.deskHub}</code> {h.custom ? '（自己设的）' : '（这台 Mac）'} <button className="ghost xs" onClick={() => { setUrl(h.custom ? h.deskHub : ''); setEdit(!edit); }}>改</button></div>
      {edit && <form className="row" onSubmit={async e => { e.preventDefault(); if (await act('setDeskHub', { url })) { setEdit(false); toast('下次一键装就用这个地址'); } }}>
        <input className="mono grow" placeholder="空 = 这台 Mac；正式：https://<项目>.supabase.co/functions/v1/desklink" value={url} onChange={e => setUrl(e.target.value)} /><button>存</button>
      </form>}
      <label className="check small dim"><input type="checkbox" checked={h.autostart} onChange={e => act('hubAutostart', { on: e.target.checked })} />开 RC Studio 时自动开 LinkHub</label>
    </div>
  );
}

// 固件页：桌面小屏的版本可以发到 LinkHub（OTA）
export function PublishButton({ build }: { build: string }) {
  const h = useStore(s => s.st?.hub);
  const [to, setTo] = useState('all');
  if (!h) return null;
  return <span className="row" style={{ display: 'inline-flex', gap: 6 }}>
    <select value={to} onChange={e => setTo(e.target.value)} className="xs">
      <option value="all">发给全部</option>
      {h.devices.map(d => <option key={d.id} value={d.id}>只发 {d.name || d.id}</option>)}
    </select>
    <button className="ghost xs" onClick={async () => { const r = await act('hubPublish', { build, targets: to === 'all' ? 'all' : [to] }); if (r) toast(`已发布 ${r.version}：小屏收到 fw_available 会自己更新（勿扰时段除外）`); }}>发布 OTA</button>
  </span>;
}
