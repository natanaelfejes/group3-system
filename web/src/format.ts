// "5 min ago", "4 h ago", "2 d ago": minutes under 60, then hours, then days
export function ago(min: number): string {
  if (Number.isNaN(min)) return '-'
  min = Math.max(0, min)
  if (min < 60) return `${min} min ago`
  if (min < 1440) return `${Math.floor(min / 60)} h ago`
  return `${Math.floor(min / 1440)} d ago`
}
