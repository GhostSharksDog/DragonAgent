import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icons';

export function SettingsDrawer({ title, close, children }: { title: string; close(): void; children: ReactNode }) {
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    const trigger = document.activeElement;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, []);
  return createPortal(<dialog className="settings-drawer" ref={ref} aria-labelledby={id}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header><h2 id={id}>{title}</h2><button type="button" className="plain" aria-label="关闭设置" onClick={close}><Icon name="close" size={20}/></button></header>
    <div className="settings-drawer-body">{children}</div>
  </dialog>, document.body);
}
