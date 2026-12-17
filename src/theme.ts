export type Theme = 'light' | 'dark';

export function parseThemeCookie(cookieHeader: string): Theme | null {
  const themeCookie = cookieHeader
    .split(';')
    .map((cookie) => cookie.trim())
    .find((cookie) => cookie.startsWith('site_theme='));

  if (!themeCookie) {
    return null;
  }

  const theme = themeCookie.slice('site_theme='.length);
  return theme === 'light' || theme === 'dark' ? theme : null;
}

export function themeCookieString(theme: Theme): string {
  return `site_theme=${theme}; Path=/; Max-Age=31536000; SameSite=Lax`;
}
