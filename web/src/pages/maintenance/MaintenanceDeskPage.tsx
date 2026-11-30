import {PageHeader} from "../../components/PageHeader.tsx";
import {Section} from "../../components/Section.tsx";
import {useEffect, useState} from "react";
import {useParams} from "react-router";
import DeskStateTag from "./components/DeskStateTag.tsx";
import {ListTable} from "../../components/ListTable.tsx";
import Error from "../../../Model/Error.ts"
import {ConfirmPopup} from "./components/ConfirmPopup.tsx";
import {deskStatus, getDesk, type DeskData} from "../../api.ts";

export function MaintenanceDeskPage() {
    const { id } = useParams();
    const [desk, setDesk] = useState<DeskData | null>(null);
    const [loadFailed, setLoadFailed] = useState<boolean>(false);
    const [openPopup, setOpenPopup] = useState<boolean>(false);

    useEffect(() => {
        if (!id) return;
        getDesk(id).then(setDesk).catch(() => setLoadFailed(true));
    }, [id]);

    if (!desk) {
        return <p className="text-sm text-neutral-500">{loadFailed ? "Could not load this desk." : "Loading..."}</p>;
    }

    const status = deskStatus(desk);
    const deskErrors = (desk.lastErrors ?? []).map((error) => new Error(`${error.time_s} s`, error.errorCode));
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
                    deskName={desk.config.name}
                    onCancel={() => setOpenPopup(false)}
                    onConfirm={() => { setOpenPopup(false);}
                }
                />
            )}
            <PageHeader title={desk.config.name} description={desk.id}>
                <div className="flex justify-between align-center w-1/3 md:w-1/5" >
                    <DeskStateTag deskState={status} />
                    <button type="button" className="btn flex-1 md:flex-none">Mark as fixed</button>
                    <button onClick={() => setOpenPopup(true)} type="button" className="btn flex-1 md:flex-none">Power Off</button>
                </div>
            </PageHeader>
            <div className="w-full flex-col  justify-between" >
                {status !== "Ok" && (
                    <div className="card py-3.5 px-2 md:w-full w-full" >
                        <p> Likely needs maintenance</p>
                    </div>
                )}
                <Section title={"Desk Info"} className="mt-3.5" >
                    <div className="flex flex-col" >
                        {Array.from(deskProps).map(([key, value]) => (
                            <div key={key} className="flex flex-row justify-between align-middle">
                                <p className="text-s text-neutral-600">{key}</p>
                                <p>{value}</p>
                            </div>
                        ))}
                    </div>
                </Section>
                <Section title="Error History" className=" md:col-span-2 md:block md:mt-5.5" >
                    {deskErrors.length === 0 && <p className="text-sm text-neutral-500">No errors.</p>}
                    <ListTable<Error> listItems={deskErrors} tableHeaders={deskErrors.length != 0 ? Object.keys(deskErrors[0]): []}
                    />
                </Section>
            </div>
        </>
    )
}
