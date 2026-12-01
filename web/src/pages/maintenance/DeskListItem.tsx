import type {ReactNode} from "react";
import DeskStateTag from "./components/DeskStateTag.tsx";

type DeskListItemProps<T extends object> = {
    item: T;
    rowIndex: number;
    action?: (item: T) => ReactNode
    numericColumns?: string[]
    hideOnMobile?: string[]
}
export function DeskListItem<T extends object>({item, rowIndex, action, numericColumns, hideOnMobile}: DeskListItemProps<T>) {
    return(
        <tr key={rowIndex} className="border-b border-neutral-200">
            {Object.entries(item).map(([propertyName, value]) => (
                <td key={propertyName} className={`px-3 py-3 ${numericColumns?.includes(propertyName) ? "text-right tabular-nums" : ""} ${hideOnMobile?.includes(propertyName) ? "max-md:hidden" : ""} ${propertyName === "Name" ? "whitespace-nowrap" : ""}`}>
                    {propertyName === "Status" ? <DeskStateTag deskState={String(value)} /> : String(value ?? "-")}
                </td>
            ))}
            {action && (
                <td className="px-3 py-3 text-right">
                    {action(item)}
                </td>
            )}
        </tr>
    );
}
