import React from 'react';
import { Archive, BookOpen, Code2, Database, FileText, GitBranch, History, Images, Menu, PanelRight, Presentation, Search, Sheet, Sun, Waves, Gem, Network, Plug, Ellipsis, Library, Image, Terminal, CircleCheck, ShieldCheck, Workflow, ChartNoAxesColumn } from 'lucide-react';

const standardIcons = {
  archive: Archive, book: BookOpen, code: Code2, database: Database, document: FileText, git: GitBranch,
  history: History, gallery: Images, menu: Menu, panel: PanelRight, slides: Presentation, search: Search,
  sheet: Sheet, sun: Sun, waves: Waves, gem: Gem, network: Network, plug: Plug, more: Ellipsis,
  library: Library, image: Image, terminal: Terminal, check: CircleCheck, verified: ShieldCheck,
  workflow: Workflow, chart: ChartNoAxesColumn, pdf: FileText,
};
export function Icon({ name, size = 20 }: { name: string; size?: number }) {
  const Standard = standardIcons[name as keyof typeof standardIcons];
  if (Standard) return <Standard aria-hidden="true" size={size} strokeWidth={1.85}/>;
  const paths: Record<string, React.ReactNode> = {
    refresh: <path d="M4 10a8 8 0 1 1 1 8M4 4v6h6"/>,
    terminal: <><rect x="3" y="4" width="18" height="16" rx="4"/><path d="m7 9 3 3-3 3m6 0h4"/></>,
    globe: <><circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/></>,
    copy: <><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M15 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h3"/></>,
    edit: <><path d="m15 4 5 5M4 20l5-1L21 7a2 2 0 0 0-5-5L4 14Z"/><path d="M3 22h18"/></>,
    film: <><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M7 4v16M17 4v16M3 8h4m-4 8h4m10-8h4m-4 8h4"/><path d="m10 9 4 3-4 3Z"/></>,
    motion: <><circle cx="15" cy="4" r="2"/><path d="m12 8 4 3 4 1m-8-4-3 4-5 1m8-5 1 7-6 6m6-6 5 1 2 5M2 6h5M1 18h3"/></>,
    image: <><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m3 17 5-5 4 4 4-6 5 7"/></>,
    upload: <><path d="M12 16V3m-5 5 5-5 5 5M4 15v6h16v-6"/></>,
    download: <><path d="M12 3v13m-5-5 5 5 5-5M4 15v6h16v-6"/></>,
    back: <path d="m14 6-6 6 6 6"/>,
    play: <path d="m7 4 14 8-14 8Z"/>,
    pause: <><path d="M8 4v16M16 4v16" strokeWidth="3"/></>,
    clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
    info: <><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/></>,
    alert: <><path d="m12 3 10 18H2Z"/><path d="M12 9v5M12 17h.01"/></>,
    trash: <><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/></>,
    lightning: <path d="m13 2-9 12h7l-1 8 10-13h-7Z"/>,
    reset: <path d="M4 10a8 8 0 1 1 1 8M4 4v6h6"/>,
    expand: <path d="M9 3H3v6M15 21h6v-6M3 3l7 7m11 11-7-7"/>,
    collapse: <path d="M3 9h6V3m12 12h-6v6M9 9 3 3m12 12 6 6"/>,
    external: <path d="M13 3h8v8M21 3 10 14M9 3H3v18h18v-6"/>,
    plus: <path d="M12 5v14M5 12h14"/>, chat: <path d="M5 4h14a2 2 0 0 1 2 2v11H8l-5 4V6a2 2 0 0 1 2-2Z"/>,
    settings: <><path d="m9.5 3-.6 2.4-2 .9-2.2-.7-2.5 4.3 1.7 1.7v2.3l-1.7 1.7 2.5 4.3 2.2-.7 2 .9.6 2.4h5l.6-2.4 2-.9 2.2.7 2.5-4.3-1.7-1.7v-2.3l1.7-1.7-2.5-4.3-2.2.7-2-.9-.6-2.4Z" transform="translate(0 -1) scale(1 .95)"/><circle cx="12" cy="11.5" r="3"/></>,
    arrow: <path d="M12 19V5m-6 6 6-6 6 6"/>, folder: <path d="M3 7V5h6l3 3h9v12H3Z"/>,
    spark: <path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5Z"/>,
    link: <><path d="m10 14 4-4M8 16l-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0M16 8l1-1a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0" transform="translate(1 1) scale(.9)"/></>,
    book: <path d="M12 5c-3-2-7-2-10-1v15c4-1 7-1 10 1 3-2 7-2 10-1V4c-3-1-7-1-10 1v15"/>,
    stop: <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/>, close: <path d="m6 6 12 12M6 18 18 6"/>,
    chevron: <path d="m8 10 4 4 4-4"/>, check: <path d="m5 12 4 4L19 6"/>,
    shield: <><path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6Z"/><path d="m8 12 3 3 5-6"/></>,
    auto: <><path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6Z"/><path d="m13 7-4 6h5l-3 5"/></>,
    unlock: <><rect x="4" y="10" width="16" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 7.5-2M12 14v3"/></>,
    file: <><path d="M14 3H5v18h14V8Z"/><path d="M14 3v5h5M8 12h8M8 16h6"/></>,
    model: <><rect x="4" y="4" width="16" height="16" rx="5"/><path d="m9 9 3 3-3 3m5 0h2"/></>,
  };
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{paths[name] ?? paths.spark}</svg>;
}
