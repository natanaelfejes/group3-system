import { PageHeader } from '../../components/PageHeader.tsx'
import {useEffect, useState} from "react";
import {StatusTile} from "../../components/StatusTile.tsx";
import {Section} from "../../components/Section.tsx";
import {ListTable} from "../../components/ListTable.tsx";
import Desk from "../../../Model/Desk.ts"
import {Link} from "react-router";
import {deskStatus, getDesks} from "../../api.ts";

// This is the Desks page maintenance sees
export function MaintenanceDesksPage() {

    const [allDesks, setAllDesks] = useState<Desk[] | null>(null);
    const [loadFailed, setLoadFailed] = useState<boolean>(false);

    useEffect(() => {
        getDesks()
            .then((desks) => setAllDesks(desks.map((desk) => {
                const newestError = desk.lastErrors?.[0];
                return new Desk(desk.id, desk.config.name, deskStatus(desk), newestError ? String(newestError.errorCode) : "", desk.usage.activationsCounter);
            })))
            .catch(() => setLoadFailed(true));
    }, []);

    if (!allDesks) {
        return <p className={`text-sm ${loadFailed ? "text-danger" : "text-neutral-600"}`}>{loadFailed ? "Could not load the desks." : "Loading..."}</p>;
    }

    const allDesksCategories = new Map<string, number>([["All", allDesks.length]]);
    allDesks.forEach((desk: Desk) => {
        allDesksCategories.set(desk.Status, (allDesksCategories.get(desk.Status) ?? 0) + 1);
    });

    // Has to be defines like that, so the needed parameters can be passed downthe component tree.
    function toggleDeskAction(item: Desk) {

        const link: string = "/desk/" + encodeURIComponent(item.Id);
        return (
            <Link to={link} className="text-sm text-blue-600 hover:underline">View ›</Link>
        )
    }

  return (
    <>
        <div className="hidden md:block">
            <PageHeader title="Desks" description="Desk errors and which desks need maintenance." />
        </div>
        <div className="h-full flex-col justify-between">
            <div className="grid grid-cols-[repeat(var(--columns),minmax(0,1fr))] gap-2 md:col-span-2 md:gap-4"
                 style={{
                     "--columns": allDesksCategories.size
                 } as React.CSSProperties}>
                {Array.from(allDesksCategories.entries()).map(([status, count]) => (
                    <StatusTile className="max-md:p-3" key={status} label={{Error: "Needs attention", Ok: "OK", Offline: "Off"}[status] ?? status} value={count.toString()} />
                ))}
            </div>

            <Section title="All desks" className="mt-4 md:col-span-2 md:block md:mt-5.5" action={<input id="sit_minutes" name="sit_minutes" type="text" className="input" placeholder="Search desk" />}>
                <ListTable<Desk> listItems={allDesks} tableHeaders={allDesks.length != 0 ? Object.keys(allDesks[0]): []}
                                 headerLabels={{Id: "ID", LastError: "Last error"}} numericColumns={["Activations"]} hideOnMobile={["Id", "LastError", "Activations"]}
                                 actionElement={toggleDeskAction} rowKey={(desk) => desk.Id}
                />
            </Section>
        </div>
    </>
  )
}
