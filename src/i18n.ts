import type { Language } from './types';

const labels = {
  en: {
    library: 'Library', contents: 'Contents', fullOrder: 'All reading sections', openContents: 'Open contents',
    hideContents: 'Hide contents', previous: 'Previous', next: 'Next',
    figureZoom: 'Enlarge image',
    close: 'Close', zoomIn: 'Increase zoom', zoomOut: 'Fit to window',
    imageUnavailable: 'This image is unavailable.', opening: 'Opening section…', failed: 'The section could not be opened.',
    offlineUnread: 'This section is not saved for offline reading. Connect to the internet and try again.', retry: 'Try again',
    notFound: 'This section is unavailable in this edition.', language: 'Reading language',
    start: 'Beginning of chapter', darkMode: 'Dark mode', lightMode: 'Light mode',
  },
  fa: {
    library: 'کتابخانه', contents: 'فهرست', fullOrder: 'ترتیب کامل کتاب', openContents: 'باز کردن فهرست',
    hideContents: 'بستن فهرست', previous: 'بخش قبل', next: 'بخش بعد',
    figureZoom: 'بزرگ‌نمایی تصویر',
    close: 'بستن', zoomIn: 'افزایش بزرگ‌نمایی', zoomOut: 'اندازهٔ پنجره',
    imageUnavailable: 'این تصویر در دسترس نیست.', opening: 'در حال باز کردن بخش…', failed: 'این بخش باز نشد.',
    offlineUnread: 'این بخش برای مطالعهٔ آفلاین ذخیره نشده است. به اینترنت وصل شوید و دوباره تلاش کنید.', retry: 'تلاش دوباره',
    notFound: 'این بخش در این ویرایش در دسترس نیست.', language: 'زبان مطالعه',
    start: 'ابتدای فصل', darkMode: 'حالت تاریک', lightMode: 'حالت روشن',
  },
};

export function copy(language: Language) {
  return labels[language];
}

export function direction(language: Language): 'rtl' | 'ltr' {
  return language === 'fa' ? 'rtl' : 'ltr';
}

export function localNumber(value: number, language: Language): string {
  return new Intl.NumberFormat(language === 'fa' ? 'fa-IR' : 'en-US', { useGrouping: false }).format(value);
}
