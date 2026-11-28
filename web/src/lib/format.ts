export const DOMAIN_LABELS: Record<string, string> = {
  fintech: 'Fintech', healthtech: 'Healthtech', edtech: 'Edtech', ai: 'AI', climate: 'Climate',
  gaming: 'Gaming', social: 'Social', ecommerce: 'E-commerce', general: 'General',
};
export const DOMAINS = Object.keys(DOMAIN_LABELS);
export const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const SLOTS = ['Morning', 'Afternoon', 'Evening'];

export function timeAgo(iso: string): string {
  const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86400)} d ago`;
}

export const initials = (name: string) => name.split(' ').map((p) => p[0]).slice(0, 2).join('').toUpperCase();
export const percent = (n: number) => `${Math.round(n * 100)}%`;
