import { PageHeader } from '../../components/PageHeader.tsx'
import {useEffect, useState} from "react";
import {StatusTile} from "../../components/StatusTile.tsx";
import {Section} from "../../components/Section.tsx";
import {ListTable} from "../../components/ListTable.tsx";
import Desk from "../../../Model/Desk.ts"
import {useNavigate} from "react-router";
import {deskStatus, getDesks} from "../../api.ts";

// This is the Desks page maintenance sees
export function MaintenanceDesksPage() {

    const navigate = useNavigate();

    const [allDesks, setAllDesks] = useState<Desk[]>([]);
    const [loadFailed, setLoadFailed] = useState<boolean>(false);

    useEffect(() => {
        getDesks()
            .then((desks) => setAllDesks(desks.map((desk) => {
                const lastError = desk.lastErrors?.[0]?.errorCode;
                return new Desk(desk.id, desk.config.name, deskStatus(desk), lastError === undefined ? "" : String(lastError), desk.usage.activationsCounter);
            })))
            .catch(() => setLoadFailed(true));
    }, []);

    const allDesksCategories = new Map<string, number>([["All", allDesks.length]]);
    allDesks.forEach((desk: Desk) => {
        allDesksCategories.set(desk.Status, (allDesksCategories.get(desk.Status) ?? 0) + 1);
    });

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
        <div className="h-full flex-col justify-between">
            <div className="grid grid-cols-1 gap-4 md:col-span-2 md:grid-cols-[repeat(var(--columns),minmax(0,1fr))]"
                 style={{
                     "--columns": allDesksCategories.size
                 } as React.CSSProperties}>
                {Array.from(allDesksCategories.entries()).map(([status, count]) => (
                    <StatusTile key={status} label={status} value={count.toString()} />
                ))}
            </div>

            <Section title="DeskList" className=" md:col-span-2 md:block md:mt-5.5" action={<input id="sit_minutes" name="sit_minutes" type="text" className="input" placeholder="Search desk" />}>
                {loadFailed && <p className="text-sm text-neutral-500">Could not load the desks.</p>}
                <ListTable<Desk> listItems={allDesks} tableHeaders={allDesks.length != 0 ? Object.keys(allDesks[0]): []}
                                 actionElement={toggleDeskAction}
                />
            </Section>
        </div>
    </>
  )
}
