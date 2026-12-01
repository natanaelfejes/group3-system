import {PageHeader} from "../../components/PageHeader.tsx";
import {Section} from "../../components/Section.tsx";
import {useEffect, useState} from "react";
import {useParams} from "react-router";
import DeskStateTag from "./components/DeskStateTag.tsx";
import {ListTable} from "../../components/ListTable.tsx";
import DeskError from "../../../Model/DeskError.ts"
import {ConfirmPopup} from "./components/ConfirmPopup.tsx";
import {deskStatus, getDesk, type DeskData} from "../../api.ts";

export function MaintenanceDeskPage() {
    const { id } = useParams();
    const [loadedDesk, setLoadedDesk] = useState<DeskData | null>(null);
    const [failedId, setFailedId] = useState<string | undefined>();
    const [openPopup, setOpenPopup] = useState<boolean>(false);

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
        return <p className={`text-sm ${failedId === id ? "text-danger" : "text-neutral-500"}`}>{failedId === id ? "Could not load this desk." : "Loading..."}</p>;
    }

    const status = deskStatus(desk);
    const deskErrors = (desk.lastErrors ?? []).map((error) => new DeskError(`${error.time_s} s`, error.errorCode));
    const deskProps = new Map<string, string>([
        ["Manufacturer", desk.config.manufacturer],
        ["Current Height", `${desk.state.position_mm / 10} cm`],
        ["Total Activations", String(desk.usage.activationsCounter)],
        ["Sit/stand changes", String(desk.usage.sitStandCounter)],
    ]);

    return (
        <>
            {openPopup && (
                <ConfirmPopup
                    title={`Power off ${desk.config.name}?`}
                    body="The desk stops responding to all controls, presets and routines until maintenance turns it back on. Matous will be notified."
                    confirmLabel="Power off"
                    onCancel={() => setOpenPopup(false)}
                    onConfirm={() => { setOpenPopup(false);}
                }
                />
            )}
            <PageHeader title={desk.config.name} description={desk.id}>
                <div className="flex justify-between align-center w-1/3 md:w-1/5" >
                    {status !== "Ok" && <DeskStateTag deskState={status} />}
                    <button type="button" className="btn flex-1 md:flex-none">Mark as fixed</button>
                    <button onClick={() => setOpenPopup(true)} type="button" className="btn flex-1 text-danger md:flex-none">Power off</button>
                </div>
            </PageHeader>
            <div className="w-full flex-col  justify-between" >
                {status !== "Ok" && (
                    <div className="mb-3.5 flex items-center gap-3 rounded-xl border tint-attention p-4 text-sm" >
                        <DeskStateTag deskState={status} />
                        <p>Likely needs maintenance</p>
                    </div>
                )}
                <div className="grid gap-4 md:grid-cols-2 md:mt-3.5" >
                    <Section title={"Desk Info"} className="order-1 md:order-none" >
                        <div className="flex flex-col" >
                            {Array.from(deskProps).map(([key, value]) => (
                                <div key={key} className="flex flex-row justify-between align-middle">
                                    <p className="text-sm text-neutral-600">{key}</p>
                                    <p>{value}</p>
                                </div>
                            ))}
                        </div>
                    </Section>
                    <Section title={"Usage - last 14 Days"} className="order-2 md:order-none" >
                        <p> Likely needs maintenance</p>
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
