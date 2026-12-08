import {DeskListItem} from "../pages/maintenance/DeskListItem.tsx";
import type {ReactNode} from "react";

type ListTableProps<T extends object> = {
    listItems: T[]
    tableHeaders: string[]
    actionElement?: (item: T) => ReactNode;
    rowKey?: (item: T) => string;
    headerLabels?: Record<string, string>;   // shown instead of the property name
    hideOnMobile?: string[];                 // property names hidden below the md breakpoint
    numericColumns?: string[];               // right-aligned, by property name

}

export function ListTable<T extends object>({listItems, tableHeaders, actionElement, rowKey, headerLabels, numericColumns, hideOnMobile}: ListTableProps<T>)  {

    return (
        <div className="mt-3.5 overflow-x-auto">
            <table className="w-full text-left text-sm">
                <thead>
                <tr className="border-b border-neutral-200 text-xs font-medium text-neutral-600">
                    {tableHeaders.map((tableHeader) => (
                        <th key={tableHeader} className={`px-3 py-3 font-medium ${numericColumns?.includes(tableHeader) ? "text-right" : ""} ${hideOnMobile?.includes(tableHeader) ? "max-md:hidden" : ""}`}>
                            {headerLabels?.[tableHeader] ?? tableHeader}
                        </th>
                    ))}
                    {actionElement && <th className="px-3 py-3"><span className="sr-only">Actions</span></th>}
                </tr>
                </thead>
                <tbody>
                {listItems.map((item: T, rowindex: number) => (
                    <DeskListItem<T> key={rowKey ? rowKey(item) : rowindex} item={item} action={actionElement} numericColumns={numericColumns} hideOnMobile={hideOnMobile} />
                ))}
                </tbody>
            </table>
        </div>
    )
}
