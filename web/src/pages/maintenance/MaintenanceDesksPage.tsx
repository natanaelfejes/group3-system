import { PageHeader } from '../../components/PageHeader.tsx'
import {useEffect, useState} from "react";
import {StatusTile} from "../../components/StatusTile.tsx";
import {Section} from "../../components/Section.tsx";
import {ListTable} from "../../components/ListTable.tsx";
import Desk from "../../../Model/Desk.ts"
import {useNavigate} from "react-router";
import {NeedsAttention} from "./components/NeedsAttention.tsx";
import {deskStatus, getDesks, openErrors} from "../../api.ts";

// This is the Desks page maintenance sees
export function MaintenanceDesksPage() {

    const navigate = useNavigate();

    const [allDesks, setAllDesks] = useState<Desk[] | null>(null);
    const [loadFailed, setLoadFailed] = useState<boolean>(false);
    const [search, setSearch] = useState<string>("");

    useEffect(() => {
        getDesks()
            .then((desks) => setAllDesks(desks.map((desk) => {
                const newestError = openErrors(desk)[0];
                return new Desk(desk.id, desk.config.name, deskStatus(desk), newestError ? String(newestError.errorCode) : "", desk.usage.activationsCounter);
            })))
            .catch(() => setLoadFailed(true));
    }, []);

    if (!allDesks) {
        return <p className="text-sm text-neutral-500">{loadFailed ? "Could not load the desks." : "Loading..."}</p>;
    }

    const allDesksCategories = new Map<string, number>([["All", allDesks.length]]);
    allDesks.forEach((desk: Desk) => {
        allDesksCategories.set(desk.Status, (allDesksCategories.get(desk.Status) ?? 0) + 1);
    });

    // Desk Id is the desk's MAC address
    const query = search.trim().toLowerCase();
    const shownDesks = allDesks.filter((desk) => desk.Name.toLowerCase().includes(query) || desk.Id.toLowerCase().includes(query));

    // Has to be defines like that, so the needed parameters can be passed downthe component tree.
    function toggleDeskAction(item: Desk) {

        const link: string = "/desk/" + encodeURIComponent(item.Id);
        return (
            <button onClick={() => navigate(link)} type="button" className="inline-flex h-[60px] w-[123px] items-center justify-center gap-2 rounded-[9px]  font-medium transition-colors hover:bg-[#d6d6d6] hover:text-[#1A1A1A]">
                View <span aria-hidden="true">→</span>
            </button>
        )
    }

  return (
    <>
        <div className="hidden md:block">
            <PageHeader title="Desks" description="Desk errors and which desks need maintenance." />
        </div>
        <NeedsAttention />
        <div className="h-full flex-col justify-between">
            <div className="grid grid-cols-1 gap-4 md:col-span-2 md:grid-cols-[repeat(var(--columns),minmax(0,1fr))]"
                 style={{
                     "--columns": allDesksCategories.size
                 } as React.CSSProperties}>
                {Array.from(allDesksCategories.entries()).map(([status, count]) => (
                    <StatusTile key={status} label={status} value={count.toString()} />
                ))}
            </div>

            <Section title="DeskList" className=" md:col-span-2 md:block md:mt-5.5" action={<input id="desk_search" name="desk_search" type="text" className="input" placeholder="Search desk" value={search} onChange={(e) => setSearch(e.target.value)} />}>
                <ListTable<Desk> listItems={shownDesks} tableHeaders={allDesks.length != 0 ? Object.keys(allDesks[0]): []}
                                 actionElement={toggleDeskAction}
                />
            </Section>
        </div>
    </>
  )
}
