type DeskStateTagProps = {
    deskState: string;
};

// The one status mark: a dot plus a word. Ok and Fixed are plain grey text, not a mark.
export default function DeskStateTag({ deskState }: DeskStateTagProps) {
    switch (deskState) {
        case "Error":
            return <span className="status status-attention">Needs attention</span>;
        case "Open":
            return <span className="status status-attention">Open</span>;
        case "Offline":
            return <span className="status status-off">Off</span>;
        case "Ok":
            return <span className="text-sm text-neutral-600">OK</span>;
        case "Fixed":
            return <span className="text-sm text-neutral-600">Fixed</span>;
        default:
            return <span className="text-sm text-neutral-600">{deskState}</span>;
    }
}
