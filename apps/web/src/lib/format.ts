const numberFormatter = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
const intFormatter = new Intl.NumberFormat('en');
const dateFormatter = new Intl.DateTimeFormat('en', {
  dateStyle: 'medium',
  timeStyle: 'short',
});

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex++;
  }
  return `${numberFormatter.format(value)} ${units[unitIndex]}`;
}

export function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return dateFormatter.format(date);
}

function plural(n: number, singular: string): string {
  return `${intFormatter.format(n)} ${singular}${n === 1 ? '' : 's'}`;
}

export function formatTimeLeft(iso: string, nowMs = Date.now()): string {
  const target = new Date(iso).getTime();
  const diffMs = target - nowMs;
  if (Number.isNaN(target) || diffMs <= 0) {
    return 'Expired';
  }

  const totalSeconds = Math.ceil(diffMs / 1000);
  if (totalSeconds < 60) {
    return plural(totalSeconds, 'second');
  }

  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) {
    return plural(totalMinutes, 'minute');
  }

  const totalHours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  if (totalHours < 24) {
    return remMinutes > 0
      ? `${plural(totalHours, 'hour')}, ${plural(remMinutes, 'minute')}`
      : plural(totalHours, 'hour');
  }

  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours > 0
    ? `${plural(days, 'day')}, ${plural(remHours, 'hour')}`
    : plural(days, 'day');
}
