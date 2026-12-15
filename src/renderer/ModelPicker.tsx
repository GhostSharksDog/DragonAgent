import React, { useEffect, useRef, useState } from 'react';
import type { Action, AgentSession, CodexCatalog, CodexModel, ModelProfile } from '../shared/contracts';
import { CollaborationPicker } from './CollaborationPicker';
import { Icon } from './Icons';

const effortNames: Record<string, string> = { none: '关闭', minimal: '极低', low: '低', medium: '中等', high: '高', xhigh: '极高', max: '最高', ultra: '极致' };
export const effortLabel = (value?: string) => value ? effortNames[value] ?? value : '推理强度';
/** DeepSeek 官方思考模式档位：关闭 / 低 / 高（默认）/ 最高。 */
export const DEEPSEEK_EFFORTS = [
  { value: 'none', description: '关闭思考模式，直接回答，速度最快。' },
  { value: 'low', description: '轻量思考，响应更快。' },
  { value: 'high', description: 'DeepSeek 官方默认强度，兼顾质量与速度。' },
  { value: 'max', description: '最充分的思考，耗时最长。' },
];
export const isDeepSeekProfile = (profile?: Pick<ModelProfile, 'baseUrl' | 'model'>) => !!profile && (/deepseek/i.test(profile.baseUrl) || /deepseek/i.test(profile.model));
export const deepseekEffort = (value?: string) => DEEPSEEK_EFFORTS.some(e => e.value === value) ? value! : 'high';
export function codexLabel(session: AgentSession, catalog: CodexCatalog) {
  return catalog.models.find(m => m.model === session.model)?.name ?? session.model ?? catalog.models.find(m => m.isDefault)?.name ?? 'Codex';
}
export function ReasoningControl({ session, model, act, openModels, save }: { session: AgentSession; model: CodexModel; act(a: Action): Promise<unknown>; openModels(): void; save?(model:string,effort:string):Promise<unknown> }) {
  const selected = Math.max(0, model.efforts.findIndex(e => e.value === (session.reasoningEffort ?? model.defaultEffort)));
  const [index, setIndex] = useState(selected), [burst, setBurst] = useState(false), [saving, setSaving] = useState(false);
  const pending = useRef(false), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const restoreFocus = useRef<HTMLElement | null>(null);
  useEffect(() => { if (!saving && restoreFocus.current) { if (restoreFocus.current.isConnected && document.activeElement === document.body) restoreFocus.current.focus(); restoreFocus.current = null; } }, [saving]);
  useEffect(() => { setIndex(selected); }, [selected, model.model]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const options = model.efforts, max = options.length - 1;
  if (!options.length) return <p className="menu-footnote">此模型未提供可调节的推理档位。</p>;
  const change = (next: number) => { setIndex(next); if (next === max && max > 0 && index < max) { setBurst(true); clearTimeout(timer.current); timer.current = setTimeout(() => setBurst(false), 1400); } };
  const commit = async (next: number) => {
    if (pending.current || (next === selected && session.model === model.model)) return;
    restoreFocus.current = document.activeElement as HTMLElement; pending.current = true; setSaving(true);
    try { const ok = await (save ? save(model.model,options[next].value) : act({ type: 'session.codexModel', id: session.id, model: model.model, effort: options[next].value })); if (ok === undefined) setIndex(selected); }
    finally { pending.current = false; setSaving(false); }
  };
  const current = options[index] ?? options[selected];
  return <section className={`reasoning-control ${index === max && max > 0 ? 'at-max' : ''} ${burst ? 'peak-burst' : ''}`} aria-label="Codex 推理设置" aria-busy={saving}>
    <div className="reasoning-heading"><Icon name="lightning" size={15}/><strong title={current.description} aria-live="polite">{effortLabel(current.value)}</strong><button aria-label="重置推理强度" title={`恢复模型默认：${effortLabel(model.defaultEffort)}`} disabled={saving} onMouseDown={e => e.preventDefault()} onClick={() => { const next = Math.max(0, options.findIndex(e => e.value === model.defaultEffort)); change(next); void commit(next); }}><Icon name="reset" size={15}/></button></div>
    <button className="reasoning-model" onClick={openModels} title="选择模型">{model.name}<Icon name="chevron" size={12}/></button>
    <div className="reasoning-track" style={{ '--effort-fill': `${max ? index / max * 100 : 100}%` } as React.CSSProperties}>
      <div className="reasoning-glow" aria-hidden="true"/><span className="reasoning-burst" aria-hidden="true">✦</span>
      <div className="reasoning-dots" aria-hidden="true">{options.map((e, i) => <i key={e.value} className={i <= index ? 'filled' : ''} title={effortLabel(e.value)}/>)}</div>
      <input type="range" aria-label="Codex 推理强度" aria-valuetext={`${effortNames[current.value] ?? current.value} (${current.value})`} min={0} max={Math.max(0, max)} step={1} value={index} disabled={saving || max <= 0} onChange={e => change(Number(e.target.value))} onPointerUp={e => void commit(Number(e.currentTarget.value))} onKeyUp={e => { if (['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(e.key)) void commit(Number(e.currentTarget.value)); }} onBlur={e => void commit(Number(e.currentTarget.value))}/>
    </div>
    <span className="sr-only" role="status">{saving ? '正在保存' : '下一条消息生效'}</span>
  </section>;
}
export function ReasoningPicker({ session, catalog, act, openModels }: { session: AgentSession; catalog: CodexCatalog; act(a: Action): Promise<unknown>; openModels(): void }) {
  useEffect(() => { if (catalog.status === 'idle') void act({ type: 'codex.models' }); }, []);
  const current = catalog.models.find(m => m.model === session.model) ?? (!session.model ? catalog.models.find(m => m.isDefault) : undefined);
  if (catalog.status === 'loading' || catalog.status === 'idle') return <p className="menu-footnote">正在读取推理档位…</p>;
  if (catalog.status === 'error') return <><p className="catalog-error">{catalog.error || '读取失败'}</p><button className="menu-action" onClick={() => void act({ type: 'codex.models' })}>重新加载</button></>;
  if (!current) return <button className="menu-action" onClick={openModels}>选择模型后设置推理强度</button>;
  return <ReasoningControl key={current.model} session={session} model={current} act={act} openModels={openModels}/>;
}
export function DeepSeekReasoningControl({ session, profile, act, openModels }: { session: AgentSession; profile: ModelProfile; act(a: Action): Promise<unknown>; openModels(): void }) {
  const options = DEEPSEEK_EFFORTS, selectedValue = deepseekEffort(session.reasoningEffort), selected = Math.max(0, options.findIndex(e => e.value === selectedValue));
  const [index, setIndex] = useState(selected), [burst, setBurst] = useState(false), [saving, setSaving] = useState(false);
  const pending = useRef(false), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const changedBySlider = useRef(false);
  useEffect(() => { setIndex(selected); }, [selected, profile.id]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const max = options.length - 1, current = options[index] ?? options[selected];
  const change = (next: number) => { setIndex(next); if (next === max && max > 0 && index < max) { setBurst(true); clearTimeout(timer.current); timer.current = setTimeout(() => setBurst(false), 1400); } };
  const commit = async (next: number, effort?: string) => {
    if (pending.current) return;
    changedBySlider.current = false;
    pending.current = true; setSaving(true);
    try { const ok = await act({ type: 'session.reasoning', id: session.id, effort }); if (ok === undefined) setIndex(selected); }
    finally { pending.current = false; setSaving(false); }
  };
  const finishDrag = (next: number) => {
    if (changedBySlider.current) void commit(next,options[next]?.value);
  };
  return <section className={`reasoning-control ${index === max && max > 0 ? 'at-max' : ''} ${burst ? 'peak-burst' : ''}`} aria-label="DeepSeek 推理设置" aria-busy={saving}>
    <div className="reasoning-heading"><Icon name="lightning" size={15}/><strong title={current.description} aria-live="polite">{effortLabel(current.value)}</strong><button aria-label="恢复默认推理强度" title="恢复 DeepSeek 默认：高" disabled={saving} onMouseDown={e => e.preventDefault()} onClick={() => { const next = Math.max(0, options.findIndex(e => e.value === 'high')); change(next); void commit(next, undefined); }}><Icon name="reset" size={15}/></button></div>
    <button className="reasoning-model" onClick={openModels} title="选择模型">{profile.name}<Icon name="chevron" size={12}/></button>
    <div className="reasoning-track" style={{ '--effort-fill': `${max ? index / max * 100 : 100}%` } as React.CSSProperties}>
      <div className="reasoning-glow" aria-hidden="true"/><span className="reasoning-burst" aria-hidden="true">✦</span>
      <div className="reasoning-dots" aria-hidden="true">{options.map((e, i) => <i key={e.value} className={i <= index ? 'filled' : ''} title={effortLabel(e.value)}/>)}</div>
      <input type="range" aria-label="DeepSeek 推理强度" aria-valuetext={`${effortLabel(current.value)} (${current.value})`} min={0} max={max} step={1} value={index} disabled={saving} onChange={event => {
        changedBySlider.current=true;
        change(Number(event.target.value));
      }} onPointerUp={event => finishDrag(Number(event.currentTarget.value))} onKeyUp={event => {
        if (['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key)) finishDrag(Number(event.currentTarget.value));
      }} onBlur={event => finishDrag(Number(event.currentTarget.value))}/>
    </div>
    <span className="sr-only" role="status">{saving ? '正在保存' : '下一条消息生效'}</span>
  </section>;
}
export function DeepSeekReasoningPicker({ session, profiles, act, openModels }: { session: AgentSession; profiles: ModelProfile[]; act(a: Action): Promise<unknown>; openModels(): void }) {
  const profile = profiles.find(p => p.id === session.profileId);
  if (!profile) return <p className="menu-footnote">请先在模型列表里选择一个 DeepSeek 连接。</p>;
  if (!isDeepSeekProfile(profile)) return <p className="menu-footnote">推理强度只对 DeepSeek 模型生效；当前连接是 {profile.model}。</p>;
  return <><DeepSeekReasoningControl session={session} profile={profile} act={act} openModels={openModels}/></>;
}
export function ModelPicker({ session, profiles, catalog, act, close }: { session: AgentSession; profiles: ModelProfile[]; catalog: CodexCatalog; act(a: Action): Promise<unknown>; close(): void }) {
  const [tab, setTab] = useState<'codex'|'dragon'|'collaboration'>(session.collaboration?.enabled?'collaboration':session.backend), [choosing, setChoosing] = useState(false);
  const loadRequested = useRef(false);
  useEffect(() => { if (tab !== 'dragon' && !loadRequested.current) { loadRequested.current = true; void act({ type: 'codex.models' }); } }, [tab]);
  const current = catalog.models.find(m => m.model === session.model) ?? (!session.model ? catalog.models.find(m => m.isDefault) : undefined);
  const choose = async (model: CodexModel) => {
    setChoosing(true);
    try {
      if (session.backend === 'codex') {
        const effort = model.efforts.some(e => e.value === session.reasoningEffort) ? session.reasoningEffort : undefined;
        await act({ type: 'session.codexModel', id: session.id, model: model.model, effort });
      } else {
        await act({ type: 'session.switch', id: session.id, backend: 'codex', model: model.model, effort: undefined });
        close();
      }
    } finally { setChoosing(false); }
  };
  return <div className={`model-picker ${tab}`}>
    {session.collaboration?.enabled && <div className="collab-banner"><span><Icon name="spark" size={15}/>当前为协作模式</span><button onClick={async () => { if (await act({ type: 'session.collaboration', id: session.id, config: { enabled: false } })) close(); }}>退出协作</button></div>}
    <div className="model-tabs" role="tablist" aria-label="模型通道"><button role="tab" aria-selected={tab === 'codex'} onClick={() => setTab('codex')}><Icon name="model" size={16}/>Codex</button><button role="tab" aria-selected={tab === 'dragon'} onClick={() => setTab('dragon')}><Icon name="spark" size={16}/>其他模型</button><button role="tab" aria-selected={tab==='collaboration'} onClick={()=>setTab('collaboration')}>协作</button></div>
    {tab === 'collaboration' ? <CollaborationPicker session={session} profiles={profiles} catalog={catalog} act={act} close={close}/> : tab === 'codex' ? <><div className="catalog-heading"><span>CODEX MODELS</span><button aria-label="刷新 Codex 模型列表" disabled={catalog.status === 'loading'} onClick={() => void act({ type: 'codex.models' })}>刷新</button></div>
      {catalog.status === 'loading' && <p className="menu-footnote">正在读取 Codex 模型…</p>}
      {catalog.status === 'error' && <p className="catalog-error" role="alert">{catalog.error || '暂时无法读取模型列表，请刷新重试。'}</p>}
      <div className="model-catalog" role="group" aria-label="Codex 模型">{catalog.models.map(m => <button key={m.model} role="menuitemradio" aria-checked={session.backend === 'codex' && current?.model === m.model} className={`menu-option ${session.backend === 'codex' && current?.model === m.model ? 'selected' : ''}`} disabled={choosing || catalog.status !== 'ready'} title={m.description} onClick={() => void choose(m)}><span className="menu-option-icon"><Icon name="model" size={18}/></span><span className="menu-option-copy"><strong>{m.name}{m.isDefault && <em>默认</em>}</strong><small>{m.model}</small></span><span className="menu-check">{session.backend === 'codex' && current?.model === m.model && <Icon name="check" size={16}/>}</span></button>)}</div>
      {catalog.status === 'ready' && !catalog.models.length && <p className="menu-footnote">Codex 未返回模型，可在设置中检查账号连接。</p>}
      {session.backend === 'codex' && session.model && !current && catalog.status === 'ready' && <p className="catalog-error">原模型不在当前列表中，请重新选择。</p>}
      {session.backend !== 'codex' && <p className="menu-footnote channel-hint">切换后继续当前聊天，下一条消息会携带最近对话摘录。</p>}
    </> : <><div className="menu-heading">DRAGON · 你的 API 连接</div><div className="model-catalog" role="group" aria-label="其他模型">{profiles.map(p => <button key={p.id} role="menuitemradio" aria-checked={session.backend === 'dragon' && session.profileId === p.id} className={`menu-option ${session.backend === 'dragon' && session.profileId === p.id ? 'selected' : ''}`} onClick={async () => { if (session.backend === 'dragon') await act({ type: 'session.model', id: session.id, profileId: p.id }); else await act({ type: 'session.switch', id: session.id, backend: 'dragon', profileId: p.id }); close(); }}><span className="menu-option-icon"><Icon name="spark" size={18}/></span><span className="menu-option-copy"><strong>{p.name}</strong><small>{p.model}</small></span><span className="menu-check">{session.backend === 'dragon' && session.profileId === p.id && <Icon name="check" size={16}/>}</span></button>)}</div>{!profiles.length && <p className="menu-footnote">还没有模型连接，可在设置中添加。</p>}{session.backend !== 'dragon' && <p className="menu-footnote channel-hint">切换后继续当前聊天，下一条消息会携带最近对话摘录。</p>}</>}
    <div className="menu-divider"/><button className="menu-action" onClick={() => { close(); void act({ type: 'window.workbench', page: 'settings' }); }}><Icon name="settings" size={17}/>管理模型连接</button>
  </div>;
}
