// Display titles for built-in pseudo-sources and connector-derived defaults on source creation.

export const BUILTIN_SOURCE_TITLES: Record<string, string> = {
  research: 'Research',
  web: 'Added on web',
};

/** Human-readable display title for a source, falling back to built-in names then machine name. */
export function displaySourceTitle(name: string, explicitTitle?: string | null): string {
  const t = typeof explicitTitle === 'string' ? explicitTitle.trim() : '';
  if (t) return t;
  return BUILTIN_SOURCE_TITLES[name] ?? name;
}

/** Default display title derived from a connector and its settings when creating a source without an explicit title. */
export function defaultSourceTitle(connector: string, settings: Record<string, unknown> = {}): string | undefined {
  if (connector === 'chat') {
    const agent = typeof settings.agent === 'string' ? settings.agent : '';
    if (/telegram/i.test(agent)) return 'Telegram';
    if (/slack/i.test(agent)) return 'Slack';
    if (/discord/i.test(agent)) return 'Discord';
    return 'Chat';
  }
  if (connector === 'folder') {
    const root = typeof settings.root === 'string' ? settings.root.trim().replace(/\/+$/, '') : '';
    const base = root.split('/').filter(Boolean).pop() ?? '';
    if (!base) return 'Folder';
    return base.charAt(0).toUpperCase() + base.slice(1);
  }
  if (connector === 'mail') return 'Mail';
  return undefined;
}
