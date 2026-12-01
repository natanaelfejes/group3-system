import {PageHeader} from "../../components/PageHeader.tsx";
import {Section} from "../../components/Section.tsx";
import {useEffect, useState} from "react";
import {useParams} from "react-router";
import DeskStateTag from "./components/DeskStateTag.tsx";
import {ListTable} from "../../components/ListTable.tsx";
import DeskError from "../../../Model/DeskError.ts"
import {ConfirmPopup} from "./components/ConfirmPopup.tsx";
import {timeAgo} from "./timeAgo.ts";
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
    // time_s is seconds since the desk started, not a clock time, so ages are measured from the newest error.
    const newestTime = Math.max(0, ...(desk.lastErrors ?? []).map((error) => error.time_s));
    const deskErrors = (desk.lastErrors ?? []).map((error) => new DeskError(timeAgo(newestTime - error.time_s), error.errorCode));
    const deskProps = new Map<string, string>([
        ["Manufacturer", desk.config.manufacturer],
        ["Current height", `${desk.state.position_mm / 10} cm`],
        ["Total activations", String(desk.usage.activationsCounter)],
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
                <div className="flex items-center gap-2" >
                    {status !== "Ok" && <span className="mr-auto md:mr-2"><DeskStateTag deskState={status} /></span>}
                    <button type="button" className="btn ml-auto md:ml-0">Mark as fixed</button>
                    <button onClick={() => setOpenPopup(true)} type="button" className="btn text-danger">Power off</button>
                </div>
            </PageHeader>
            <div className="w-full flex-col  justify-between" >
                {status !== "Ok" && (
                    <div className="mb-3.5 rounded-xl border tint-attention p-4 text-sm" >
                        <p>Likely needs maintenance</p>
                    </div>
                )}
                <div className="grid gap-4 md:grid-cols-2 md:mt-3.5" >
                    <Section title={"Desk info"} className="order-1 md:order-none" >
                        <div className="flex flex-col" >
                            {Array.from(deskProps).map(([key, value]) => (
                                <div key={key} className="flex flex-row justify-between align-middle">
                                    <p className="text-sm text-neutral-600">{key}</p>
                                    <p className="tabular-nums">{value}</p>
                                </div>
                            ))}
                        </div>
                    </Section>
                    <Section title={"Usage, last 14 days"} className="order-2 md:order-none" >
                        <p className="text-sm text-neutral-500">Daily usage is not available yet.</p>
                    </Section>
                </div>
                <Section title="Error history" className=" md:col-span-2 md:block md:mt-5.5" >
                    {deskErrors.length === 0 && <p className="text-sm text-neutral-500">No errors.</p>}
                    <ListTable<DeskError> listItems={deskErrors} tableHeaders={deskErrors.length != 0 ? Object.keys(deskErrors[0]): []} numericColumns={["Code"]}
                    />
                </Section>
            </div>
        </>
    )
}
