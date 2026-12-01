import { useState } from 'react';
import { copy } from './i18n';
import { Icon } from './icons';
import type { Language } from './types';

export function ThemeToggle({ language }: { language: Language }) {
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === 'dark');
  const text = copy(language);

  function toggle() {
    const root = document.documentElement;
    const theme = dark ? 'light' : 'dark';
    root.dataset.theme = theme;
    setDark(!dark);

    const themeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (themeColor) themeColor.content = getComputedStyle(root).getPropertyValue('--paper').trim();

    try {
      localStorage.setItem('reading-room:theme', theme);
    } catch {
      // The current page can still change themes without storage.
    }
  }

  return <button type="button" className="theme-toggle icon-button" aria-label={text.darkMode}
    aria-pressed={dark} title={dark ? text.lightMode : text.darkMode} onClick={toggle}>
    <Icon name={dark ? 'sun' : 'moon'} size={19} />
  </button>;
}
