// Seconds as "45 s", "12 min" or "3 h 28 min". Whole days stay in hours ("49 h 5 min").
export function formatDuration(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds < 0) return "-";
    if (seconds < 60) return `${Math.floor(seconds)} s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes} min`;
    return `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
}
