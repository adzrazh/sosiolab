import {Icon} from './icons.js';
import { useEffect, useState } from 'react';
import {useBrandScope} from './BrandContext.js';
import type { MouseEvent, ReactNode } from 'react';

export {Icon,type IconName} from './icons.js';

export function Logo({ compact = false }: { compact?: boolean }) {
  return <span className="logo"><span className="logo-mark" aria-hidden="true"><i /><i /><i /><i /></span>{!compact && <span>SosioLab</span>}</span>;
}

export function Link({ href, children, className, onClick, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  const scope=useBrandScope();
  const click = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0 || href.startsWith('#') || rest.target) return;
    if (href.startsWith('/')) {
      event.preventDefault();
      if(scope.navigate){scope.navigate(href);return;}
      window.history.pushState({}, '', href);
      window.dispatchEvent(new PopStateEvent('popstate'));
      window.scrollTo({ top: 0 });
    }
  };
  return <a href={href} className={className} onClick={click} {...rest}>{children}</a>;
}

export function ThemeToggle() {
  const [theme, setTheme] = useState(() => {
    try { return localStorage.getItem('sosiolab-theme') ?? 'dark'; } catch { return 'dark'; }
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('sosiolab-theme', theme); } catch { /* Theme still works without storage. */ }
  }, [theme]);
  return <button className="icon-button" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} aria-label={theme === 'dark' ? 'Gunakan tema terang' : 'Gunakan tema gelap'} title={theme === 'dark' ? 'Tema terang' : 'Tema gelap'}><Icon name={theme === 'dark' ? 'sun' : 'moon'} size={18} /></button>;
}

export function Badge({ children, tone = '' }: { children: ReactNode; tone?: string }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}

export function PageIntro({ eyebrow, title, children, action }: { eyebrow: string; title: string; children: ReactNode; action?: ReactNode }) {
  return <div className="page-intro"><div><p className="eyebrow">{eyebrow}</p><h1>{title}</h1><p className="muted">{children}</p></div>{action && <div className="intro-action">{action}</div>}</div>;
}
