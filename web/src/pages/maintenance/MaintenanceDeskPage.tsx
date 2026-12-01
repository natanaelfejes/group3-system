import {PageHeader} from "../../components/PageHeader.tsx";
import {Section} from "../../components/Section.tsx";
import {useEffect, useState} from "react";
import {useParams} from "react-router";
import DeskStateTag from "./components/DeskStateTag.tsx";
import {ListTable} from "../../components/ListTable.tsx";
import DeskError from "../../../Model/DeskError.ts"
import {deskStatus, getDesk, type DeskData} from "../../api.ts";

export function MaintenanceDeskPage() {
    const { id } = useParams();
    const [loadedDesk, setLoadedDesk] = useState<DeskData | null>(null);
    const [failedId, setFailedId] = useState<string | undefined>();

    useEffect(() => {
        if (!id) return;
        let ignore = false;
        getDesk(id)
            .then((loaded) => { if (!ignore) setLoadedDesk(loaded); })
            .catch(() => { if (!ignore) setFailedId(id); });
        return () => { ignore = true; };
    }, [id]);

    // loadedDesk can still be the previous desk right after the route changes
    const desk = loadedDesk?.id === id ? loadedDesk : null;
    if (!desk) {
        return <p className="text-sm text-neutral-500">{failedId === id ? "Could not load this desk." : "Loading..."}</p>;
    }

    const status = deskStatus(desk);
    const deskErrors = (desk.lastErrors ?? []).map((error) => new DeskError(`${error.time_s} s`, error.errorCode));
    const last = desk.lastErrors?.[0];
    const lastErrorText = last ? `Latest: code ${last.errorCode} at ${last.time_s} s.` : "No errors recorded.";
    const deskProps = new Map<string, string>([
        ["Manufacturer", desk.config.manufacturer],
        ["Current Height", `${desk.state.position_mm / 10} cm`],
        ["Total Activations", String(desk.usage.activationsCounter)],
        ["Sit/stand changes", String(desk.usage.sitStandCounter)],
    ]);

    return (
        <>
            <PageHeader title={desk.config.name} description={desk.id}>
                <DeskStateTag deskState={status} />
            </PageHeader>
            <div className="w-full flex-col  justify-between" >
                {status !== "Ok" && (
                    <div className="card py-3.5 px-2 md:w-full w-full" >
                        <p>Desk reports a fault. {lastErrorText}</p>
                    </div>
                )}
                <div className="grid gap-4 md:grid-cols-2 md:mt-3.5" >
                    <Section title={"Desk Info"} className="order-1 md:order-none" >
                        <div className="flex flex-col" >
                            {Array.from(deskProps).map(([key, value]) => (
                                <div key={key} className="flex flex-row justify-between align-middle">
                                    <p className="text-s text-neutral-600">{key}</p>
                                    <p>{value}</p>
                                </div>
                            ))}
                        </div>
                    </Section>
                    <Section title={"Errors"} className="order-2 md:order-none" >
                        <p>{desk.lastErrors?.length ?? 0} on record. {lastErrorText}</p>
                    </Section>
                </div>
                <Section title="Error History" className=" md:col-span-2 md:block md:mt-5.5" >
                    {deskErrors.length === 0 && <p className="text-sm text-neutral-500">No errors.</p>}
                    <ListTable<DeskError> listItems={deskErrors} tableHeaders={deskErrors.length != 0 ? Object.keys(deskErrors[0]): []}
                    />
                </Section>
            </div>
        </>
    )
}
