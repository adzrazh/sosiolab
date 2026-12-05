import {useEffect, useId, useRef, type ReactNode} from 'react';
import {Icon} from './ui.js';

export function Dialog({title, children, onClose,className='',closeLabel='Tutup detail',closeDisabled=false}: {
  title: string; children: ReactNode; onClose(): void; className?:string; closeLabel?:string; closeDisabled?:boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId=useId();
  const close = useRef(onClose); close.current = onClose;
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const dialog = ref.current;
    dialog?.showModal();
    return () => { dialog?.close(); if (opener?.isConnected) opener.focus(); };
  }, []);
  return <dialog ref={ref} className={`scope-dialog ${className}`} aria-labelledby={titleId} onCancel={event => {event.preventDefault(); if(!closeDisabled)close.current();}}>
    <div className="section-heading"><h2 id={titleId}>{title}</h2><button className="icon-button" type="button" aria-label={closeLabel} onClick={onClose} disabled={closeDisabled} autoFocus><Icon name="close"/></button></div>
    {children}
  </dialog>;
}
