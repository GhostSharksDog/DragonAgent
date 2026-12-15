import { applySnapshotPatch } from '../shared/snapshot-patch';
import { KnowledgePage, ExecutionInspector } from './Knowledge';
import { ApprovalCard } from './ApprovalCard';

import { ContextStatsBar } from './ContextStatsBar';
import { ResultPanel } from './ResultPanel';
import { Timeline } from './Timeline';
import { wallpaperUrl, applyAppearance } from './Appearance';

import './appearance.css';
import { BubbleChat } from './BubbleChat';
import { Composer } from './ComposerControls';
import { Icon } from './Icons';
import { DragonMark, ModelMark } from './Brand';
import { WorkbenchNavigation, pageTitles, type WorkbenchPage } from './WorkbenchNavigation';
import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Action, AgentSession, Snapshot, PendingRequest } from '../shared/contracts';
import { isBusy } from '../shared/contracts';
import { Pet } from '../pet/renderer/Pet';
import { BalanceBubble } from './BalanceBubble';
import type { Activity, AppSnapshot } from '../pet/shared/types';
import { validPetBehavior } from '../shared/pet-behavior';
import './styles.css';
import './chrome.css';
import './workbench040.css';
import './workbench060.css';
import './turn-memory.css';
import './workbench.css';
const Settings = lazy(() => import('./Settings').then(module => ({default:module.Settings})));
const Illustration = lazy(() => import('./Illustration').then(module => ({ default: module.Illustration })));
const StudioPage = lazy(() => import('./StudioPage').then(module => ({ default: module.StudioPage })));
const windowView = new URLSearchParams(location.search).get('view');
const view = windowView === 'pet' || windowView === 'bubble' ? windowView : 'workbench';
document.documentElement.dataset.view = view;
document.documentElement.dataset.theme = new URLSearchParams(location.search).get('theme') === 'dark' ? 'dark' : 'light';
document.body.dataset.view = view;

const labels: Record<string, string> = { paused: '额度已用完，等待继续', idle: '待开始', running: '执行中', waiting: '等待你确认', stopping: '正在停止', completed: '已完成', cancelled: '已停止', error: '执行失败', interrupted: '上次任务中断' };
/** 刚完成/刚出错的动画窗口：只在这段时间内把会话状态当成一次性动作。 */
const SHOT_MS = 8_000;
/**
 * 桌宠窗口没有单独的运行时快照，状态从工作台快照推导：
 * 审批/提问优先，其次运行中（正在输出=说话），再是刚完成的一次性动作。
 */
function adapt(state: Snapshot): AppSnapshot {
  const petChat = state.sessions.find(s => s.id === state.petChat?.sessionId);
  const selected = state.sessions.find(s => s.id === state.selectedSessionId);
  const isSpeaking = (session?: AgentSession) => {
    const speech = session && state.petSpeech?.[session.id];
    return !!speech && (speech.until > Date.now() || session?.messages.findLast(m => m.role === 'assistant')?.id === speech.messageId
      && session.messages.at(-1)?.partial === true);
  };
  const bubbleReply = state.petView !== 'hidden' && state.petView !== 'quota' && petChat;
  const scoped = bubbleReply && (isSpeaking(petChat) || petChat.pending.length) ? petChat : selected ?? petChat;
  const pending = scoped?.pending ?? [];
  const recent = scoped ? Date.now() - scoped.updatedAt < SHOT_MS : false;
  const activity: Activity =
    pending.some(r => r.kind === 'approval') ? 'awaiting-approval'
    : pending.some(r => r.kind === 'question') ? 'awaiting-input'
    : isSpeaking(scoped) ? 'speaking'
    : scoped && ['running', 'waiting', 'stopping'].includes(scoped.status) ? 'thinking'
    : scoped?.status === 'completed' && recent ? 'success'
    : scoped?.status === 'error' && recent ? 'error'
    : state.sessions.some(isBusy) ? 'thinking'
    : 'idle';
  return { skin: state.skin, assistant: { activity, pending: scoped?.pending ?? [], quota: state.quota }, bubbleMode: state.petView === 'hidden' ? 'hidden' : 'quick', quickView: state.petView === 'reply' ? 'chat' : state.petView, direction: 'right', motion: 'idle', animationStartedAt: state.animationStartedAt, settings: {}, petBehavior: validPetBehavior(state.settings.pet.behavior), version: state.version } as unknown as AppSnapshot;
}
/** 只比较桌宠外观/行为真正读取的字段，正文 token 变化不再重渲染整个 Pet。 */
function samePetSnapshot(previous: { snapshot: AppSnapshot | null }, next: { snapshot: AppSnapshot | null }) {
  if (previous.snapshot === next.snapshot) return true;
  const before = previous.snapshot, after = next.snapshot;
  if (!before || !after) return false;
  return comparePetSnapshot(before, after);
}
function comparePetSnapshot(previous: AppSnapshot, next: AppSnapshot) {
  return previous.assistant.activity === next.assistant.activity
    && previous.motion === next.motion
    && previous.direction === next.direction
    && previous.animationStartedAt === next.animationStartedAt
    && previous.bubbleMode === next.bubbleMode
    && previous.quickView === next.quickView
    && previous.skin?.baseUrl === next.skin?.baseUrl
    && JSON.stringify(previous.skin?.manifest) === JSON.stringify(next.skin?.manifest)
    && JSON.stringify(previous.petBehavior) === JSON.stringify(next.petBehavior)
    && JSON.stringify(previous.rigPlayback) === JSON.stringify(next.rigPlayback);
}
const PetWindow = React.memo(Pet, samePetSnapshot);
function Request({request,act}:{request:PendingRequest;act(a:Action):Promise<unknown>}) {return <ApprovalCard request={request} act={act}/>;}
function Conversation({ session, act, compact = false }: { session: AgentSession; act(a: Action): Promise<unknown>; compact?: boolean }) { return <Timeline session={session} act={act} compact={compact} renderRequest={r=><Request request={r} act={act} key={r.id}/>}/>; }
function Workbench({ state, act }: { state: Snapshot; act(a: Action): Promise<unknown> }) {
  const [page, setPage] = useState<WorkbenchPage>('chat'), [permissions, setPermissions] = useState(false), [origins, setOrigins] = useState('');
  const backend = state.settings.selectedBackend ?? 'dragon', profile = state.settings.selectedProfile;
  const s = state.sessions.find(v => v.id === state.selectedSessionId);
  useEffect(() => { if (state.workbenchPage && Object.hasOwn(pageTitles, state.workbenchPage)) setPage(state.workbenchPage as WorkbenchPage); }, [state.workbenchPageRevision]);
  const create = async (text?: string) => { const id = await act({ type: 'session.create', backend, profileId: profile }); if (typeof id === 'string' && text) await act({ type: 'session.draft', id, text }); setPage('chat'); };
  return <div className={`app-shell ${state.settings.layout?.leftCollapsed ? 'left-collapsed' : ''} ${state.settings.layout?.rightCollapsed !== false ? 'right-collapsed' : ''}${state.settings.wallpaper ? ' has-wallpaper' : ''}`}>{state.settings.wallpaper && <div className="wallpaper-layer" style={{ backgroundImage: 'url(' + wallpaperUrl(state.settings.wallpaper.file) + ')', opacity: 'var(--wallpaper-opacity)', filter: 'blur(var(--wallpaper-blur))' }}><i style={{ opacity: 'var(--wallpaper-dim)' }}/></div>}<div className="app-chrome"><button className="plain sidebar-toggle" aria-label={state.settings.layout?.leftCollapsed?'展开导航':'收起导航'} title="切换导航栏" onClick={()=>void act({type:'layout.save',leftCollapsed:!state.settings.layout?.leftCollapsed})}><Icon name="menu" size={18}/></button><span className="chrome-name">DragonAgent</span></div><WorkbenchNavigation state={state} page={page} session={s} navigate={setPage} create={create} act={act}/>
    <div className="main-area"><header className="topbar"><div><strong>{page === 'chat' ? s?.title ?? '新对话' : pageTitles[page]}</strong></div><button className="plain sidebar-toggle" aria-label={state.settings.layout?.rightCollapsed!==false?'展开侧栏':'收起侧栏'} title="切换右侧栏" onClick={()=>void act({type:'layout.save',rightCollapsed:state.settings.layout?.rightCollapsed===false})}><Icon name="panel" size={18}/></button><button className={`summon ${state.settings.pet.visible ? 'selected' : ''}`} onClick={() => void act({ type: 'pet.toggle' })}><Icon name="spark" size={16}/>{state.settings.pet.visible ? '龙娘已在桌面' : '召唤龙娘'}<kbd>Ctrl Alt D</kbd></button></header>
      {page === 'knowledge' ? <KnowledgePage state={state} session={s} act={act}/> : page === 'illustration' ? <Suspense fallback={<div className="loading" role="status">正在打开角色插画…</div>}><Illustration state={state} act={act}/></Suspense> : page === 'workshop' ? <Suspense fallback={<div className="loading" role="status">正在打开外观工坊…</div>}><StudioPage state={state} act={act}/></Suspense> : page !== 'chat' ? <Suspense fallback={<div className="loading" role="status">正在打开设置…</div>}><Settings state={state} page={page} act={act}/></Suspense> : !s ? <div className="welcome"><div className="welcome-emblem"><DragonMark size={64}/></div><h1>今天想做什么？</h1><div className="starter-grid">{[['link', '探索一个问题', '搜索网页，梳理资料与来源', '帮我搜索并整理一个主题的资料：'], ['folder', '整理我的工作', '从选定文件夹开始，逐步完成', '帮我整理工作文件夹，先提出一个方案：'], ['spark', '一起创造点什么', '把想法变成代码或一份文档', '我想用 TypeScript 做一个项目：']].map(([icon, title, caption, text]) => <button className="starter" key={title} onClick={() => void create(text)}><Icon name={icon} /><strong>{title}</strong><span>{caption}</span><b>↗</b></button>)}</div><button className="primary start-button" onClick={() => void create()}>开始对话<span>→</span></button></div> : <div className="workspace"><div className="chat-column"><div className="session-bar"><span className="session-engine" title={s.backend === 'dragon' ? 'Dragon 自研内核' : 'Codex'}><ModelMark profile={state.settings.profiles.find(p => p.id === s.profileId)} codex={s.backend === 'codex'}/></span><span>{s.backend === 'codex' ? `${s.model ?? '账号默认模型'}${s.reasoningEffort ? ' · ' + s.reasoningEffort : ''}` : state.settings.profiles.find(p => p.id === s.profileId)?.model ?? '未配置模型'}</span><span className={`status ${s.status}`}>{labels[s.status]}</span><button className="plain" onClick={() => { setOrigins(s.origins.join('\n')); setPermissions(!permissions); }}>权限与目录</button></div>{permissions && <div className="permission-panel"><div className="section-title"><strong>本会话权限</strong><button className="plain" onClick={() => setPermissions(false)}>关闭</button></div><p className="hint">{s.workspace || '尚未选择文件夹'}</p><button onClick={() => void act({ type: 'session.workspace', id: s.id })}>选择工作文件夹</button><label>允许访问的网站（每行一个）<textarea rows={2} value={origins} onChange={e => setOrigins(e.target.value)} /></label><label className="check"><input type="checkbox" checked={s.browserInput} disabled={isBusy(s)} onChange={e => void act({ type: 'session.permissions', id: s.id, origins: origins.split('\n').filter(Boolean), browserInput: e.target.checked, terminalEnabled: s.terminalEnabled })} />允许在获准网站填写内容</label><label className="check"><input type="checkbox" checked={s.terminalEnabled} disabled={isBusy(s)} onChange={e => void act({ type: 'session.permissions', id: s.id, origins: origins.split('\n').filter(Boolean), browserInput: s.browserInput, terminalEnabled: e.target.checked })} />启用命令执行（按当前权限等级审批）</label><button disabled={isBusy(s)} onClick={() => void act({ type: 'session.permissions', id: s.id, origins: origins.split('\n').filter(Boolean), browserInput: s.browserInput, terminalEnabled: s.terminalEnabled })}>保存网站范围</button></div>}{s.messages.length ? <Conversation session={s} act={act} /> : <div className="empty-chat"><div className="welcome-emblem"><DragonMark size={43}/></div><h2>开始对话</h2></div>}
        <div className="composer-wrap" data-session-id={s.id}>
                <Composer
          session={s}
          sessions={state.sessions}
          profiles={state.settings.profiles}
          catalog={state.codexCatalog}
          act={act}
        />

        <ContextStatsBar
          session={s}
          profiles={state.settings.profiles}
          act={act}
        />
        </div>
      </div><aside className="inspector"><ExecutionInspector session={s} act={act}/><ResultPanel state={state} session={s} act={act} /></aside></div>}
    </div></div>;
}
function PetBubble({ state, act }: { state: Snapshot; act(action: Action): Promise<unknown> }) {
  const quota = state.petView === 'quota';
  const simple = !quota && state.settings.pet.chatMode !== 'detailed';
  const layout = simple ? state.compactBubbleLayout : undefined;
  const body = layout?.body;
  const contentStyle = layout && body ? {
    left: `${body.x / layout.width * 100}%`, top: `${body.y / layout.height * 100}%`,
    width: `${body.width / layout.width * 100}%`, height: `${body.height / layout.height * 100}%`,
  } : undefined;
  return <div className={`bubble-shell${simple ? ' simple-bubble' : ''}${layout ? ' compact-bubble' : ''}`} data-tail-edge={layout?.tailEdge}>
    {layout && <svg className="compact-bubble-outline" viewBox={`0 0 ${layout.width} ${layout.height}`} preserveAspectRatio="none" aria-hidden="true">
      <path d={layout.outline} strokeWidth="3" strokeLinejoin="round" />
    </svg>}
    {quota ? <BalanceBubble state={state} act={act}/> : <div className="bubble-chat-body" style={contentStyle}><BubbleChat state={state} act={act}/></div>}
  </div>;
}
function App() {
  const [state, setState] = useState<Snapshot | null>(null), [error, setError] = useState('');
  const [, refreshPetActivity] = useState(0);
  const kind = view;
  useEffect(() => {
    if (kind !== 'pet' || !state) return;
    const now = Date.now();
    const deadlines = [state.selectedSessionId, state.petChat?.sessionId].flatMap(id => {
      if (!id) return [];
      const session = state.sessions.find(s => s.id === id);
      return [state.petSpeech?.[id]?.until ?? 0, (session?.updatedAt ?? 0) + SHOT_MS].filter(value => value > now);
    });
    const timers = [...new Set(deadlines)].map(value => setTimeout(() => refreshPetActivity(n => n + 1), value - now + 5));
    return () => timers.forEach(clearTimeout);
  }, [kind, state]);
  useEffect(()=>{if(kind!=='bubble')return;const close=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!e.isComposing&&e.keyCode!==229){e.preventDefault();void window.dragon.action({type:'pet.view',view:'hidden'});}};window.addEventListener('keydown',close);return()=>window.removeEventListener('keydown',close);},[]);
  useEffect(() => {
    document.body.dataset.view = kind;
    let current: Snapshot | undefined;
    let active = true;
    let loading = false;
    let wantedRevision = -1;
    const update = (value: Snapshot) => {
      if (!active || current && value.revision < current.revision) return;
      current = value; setState(value);
    };
    const refresh = () => {
      if (loading || !active) return;
      loading = true;
      void window.dragon.snapshot().then(value => {
        update(value); loading = false;
        if (active && (current?.revision ?? -1) < wantedRevision) refresh();
      }).catch(error => { loading = false; if (active) setError(error.message); });
    };
    const unsubscribe = window.dragon.subscribe(update);
    const offPatch = window.dragon.subscribePatch?.(patch => {
      if (current && patch.revision <= current.revision) return;
      const updated = current && applySnapshotPatch(current,patch);
      if (updated) update(updated);
      else { wantedRevision = Math.max(wantedRevision,patch.revision); refresh(); }
    });
    refresh();
    return () => { active=false; unsubscribe(); offPatch?.(); };
  }, [kind]);
  useEffect(() => {
    const sync = () => { document.documentElement.dataset.inactive = String(document.hidden || !document.hasFocus()); };
    sync();
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('focus', sync);
    window.addEventListener('blur', sync);
    return () => { document.removeEventListener('visibilitychange', sync); window.removeEventListener('focus', sync); window.removeEventListener('blur', sync); };
  }, []);
  useEffect(() => { if (state) document.documentElement.dataset.theme = state.resolvedTheme; }, [state?.resolvedTheme]);
  useEffect(()=>{if(!state)return;applyAppearance(state.settings.appearance??{},state.settings.wallpaper);const preview=(event:Event)=>{const detail=(event as CustomEvent).detail;applyAppearance(detail.values,detail.wallpaper);};window.addEventListener('appearance-preview',preview);return()=>window.removeEventListener('appearance-preview',preview);},[state?.settings.appearance,state?.settings.wallpaper]);
  useEffect(() => { if (state) document.documentElement.dataset.accent = state.settings.accent ?? 'violet'; }, [state?.settings.accent]);
  // 稳定 act 身份，让历史消息里的 RichText 可以跳过重复的 Markdown 解析。
  const act = useCallback(async (action: Action) => { try { const result = await window.dragon.action(action); setError(''); return result; } catch (e) { setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); return undefined; } }, []);
  if (!state) return <div className="loading">{error || '龙娘正在准备工作空间…'}</div>;
  const s = state.sessions.find(s => s.id === (kind === 'bubble' ? state.petChat?.sessionId : state.selectedSessionId));
  if (kind === 'pet') return <PetWindow snapshot={adapt(state)}/>;
  return <>{kind === 'bubble' ? <PetBubble state={state} act={act}/> : <Workbench state={state} act={act}/ >}{error && <div className="toast" role="alert"><span>{error}</span><button onClick={() => setError('')}>×</button></div>}</>;
}
// Files dropped outside the composer must not navigate this window away.
for (const type of ['dragover', 'drop'] as const) window.addEventListener(type, event => { if (event.dataTransfer?.types.includes('Files')) event.preventDefault(); });
createRoot(document.getElementById('root')!).render(<App/>);

import './bubble040.css';
import './pet-bubble.css';
