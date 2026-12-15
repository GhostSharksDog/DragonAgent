import { useState } from 'react';
import type { Action, AgentSession, Snapshot } from '../shared/contracts';
import { DragonMark, type BrandState } from './Brand';
import { HistoryList } from './HistoryList';
import { Icon } from './Icons';

export const pageTitles = {
  chat: '对话', knowledge: '知识库', illustration: '角色插画', workshop: '外观工坊',
  mcp: '工具连接', settings: '设置', memory: '记忆与历史',
};

export type WorkbenchPage = keyof typeof pageTitles;

export function brandState(session?: AgentSession): BrandState {
  if (!session) return 'idle';
  if (session.pending.length || session.status === 'waiting') return 'waiting';
  if (session.status === 'running' || session.status === 'stopping') {
    const active = session.tools.filter(tool => tool.runId === session.runId && tool.status === 'running');
    return active.some(tool => tool.name === 'knowledge_search') ? 'searching' : active.length ? 'working' : 'thinking';
  }
  if (session.status === 'error' || session.status === 'interrupted') return 'error';
  return session.status === 'completed' ? 'success' : 'idle';
}

export function WorkbenchNavigation({ state, page, session, navigate, create, act }: {
  state: Snapshot;
  page: WorkbenchPage;
  session?: AgentSession;
  navigate(page: WorkbenchPage): void;
  create(): Promise<void>;
  act(action: Action): Promise<unknown>;
}) {
  const [studio, setStudio] = useState(false);
  const recent = state.sessions.filter(item => !item.archived);
  const navButton = (id: WorkbenchPage, icon: string, label = pageTitles[id]) => (
    <button className={page === id ? 'active' : ''} title={label} aria-current={page === id ? 'page' : undefined}
      aria-label={label} onClick={() => { setStudio(false); navigate(id); }}>
      <Icon name={icon} size={19}/><span className="nav-text">{label}</span>
    </button>
  );
  return <aside className="sidebar">
    <div className="brand"><div className="brand-emblem"><DragonMark size={32} state={brandState(session)}/></div><div className="brand-wordmark">DragonAgent</div></div>
    <button className="new-chat" title="新的对话" aria-label="新的对话" onClick={() => void create()}>
      <Icon name="plus" size={18}/><span className="nav-text">新的对话</span>
    </button>
    <nav aria-label="工作空间">
      {navButton('chat', 'chat')}
      {navButton('knowledge', 'library')}
      <button className={['illustration', 'workshop'].includes(page) ? 'active' : ''} aria-label="创作" title="创作"
        aria-expanded={studio} onClick={() => setStudio(!studio)}>
        <Icon name="gallery" size={19}/><span className="nav-text">创作</span><span className="nav-chevron"><Icon name="chevron" size={14}/></span>
      </button>
      {studio && <div className="studio-nav">{navButton('illustration', 'image')}{navButton('workshop', 'film')}</div>}
      {navButton('mcp', 'plug', '工具')}
    </nav>
    <div className="nav-label history-label">最近对话<span>{recent.length}</span></div>
    <div className="history">
      <HistoryList sessions={recent} selectedId={page === 'chat' ? session?.id : null}
        select={id => { void act({ type: 'session.select', id }); navigate('chat'); }} act={act} compact/>
      {!recent.length && <p className="history-empty">暂无对话</p>}
    </div>
    <nav className="sidebar-bottom" aria-label="偏好与历史">
      {navButton('memory', 'history')}
      {navButton('settings', 'settings')}
      <div className="runtime-state"><i className={state.backends.dragon.state === 'ready' ? 'online' : ''}/>
        <span>{state.backends.dragon.state === 'ready' ? 'Dragon 已就绪' : '本地工作空间'}</span><small>v{state.version}</small>
      </div>
    </nav>
  </aside>;
}
