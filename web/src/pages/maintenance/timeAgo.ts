// "Latest" (under a minute), "12 min ago", "3 h ago", "2 d ago" for an age given in seconds.
export function timeAgo(seconds: number): string {
    if (seconds < 60) return "Latest";
    if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
    return `${Math.floor(seconds / 86400)} d ago`;
}
