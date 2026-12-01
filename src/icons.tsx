import type { ReactNode } from 'react';

const paths = {
  book: <><path d="M12 5.4c-2.6-2-5.5-2.2-8.7-1.2v14c3.2-1 6.1-.8 8.7 1.2 2.7-2 5.5-2.2 8.7-1.2v-14c-3.2-1-6-.8-8.7 1.2Z"/><path d="M12 5.4v14M6.3 8.2c1.2-.2 2.2-.1 3.2.3m4.9 0c1-.4 2-.5 3.2-.3"/></>,
  plus: <path d="M12 5v14M5 12h14"/>,
  right: <path d="M4 12h15m-6-6 6 6-6 6"/>,
  left: <path d="M20 12H5m6-6-6 6 6 6"/>,
  menu: <path d="M4 6h16M4 12h16M4 18h16"/>,
  zoom: <><circle cx="10.7" cy="10.7" r="5.7"/><path d="m19.7 19.7-5-5m-4-7v6m-3-3h6"/></>,
  close: <path d="m6 6 12 12M18 6 6 18"/>,
  check: <path d="m5 12 4.8 4.8L19 7.6"/>,
  chevron: <path d="m9 6 6 6-6 6"/>,
  offline: <><path d="M2.5 8.5a16 16 0 0 1 19 0m-16 3.4a11 11 0 0 1 13 0m-10 3.3a6 6 0 0 1 7 0"/><circle cx="12" cy="18.5" r=".8" fill="currentColor" stroke="none"/></>,
  file: <><path d="M7 3.5h6.5l4 4v13H7zm6 0V8h4.5M9.7 12h5.1m-5.1 3.4h5.1"/></>,
  moon: <path d="M20.5 15.1A8.8 8.8 0 0 1 8.9 3.5a8.8 8.8 0 1 0 11.6 11.6Z"/>,
  sun: <><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/></>,
} satisfies Record<string, ReactNode>;

export function Icon({ name, size = 20 }: { name: keyof typeof paths; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}
