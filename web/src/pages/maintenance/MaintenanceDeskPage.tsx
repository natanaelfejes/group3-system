import {PageHeader} from "../../components/PageHeader.tsx";
import {Section} from "../../components/Section.tsx";
import {useEffect, useState} from "react";
import {useParams} from "react-router";
import DeskStateTag from "./components/DeskStateTag.tsx";
import {ListTable} from "../../components/ListTable.tsx";
import DeskError from "../../../Model/DeskError.ts"
import {ConfirmPopup} from "./components/ConfirmPopup.tsx";
import {formatDuration} from "./formatDuration.ts";
import {deskStatus, openErrors, getDesk, markErrorsFixed, setDeskPower, type DeskData} from "../../api.ts";

export function MaintenanceDeskPage() {
    const { id } = useParams();
    const [loadedDesk, setLoadedDesk] = useState<DeskData | null>(null);
    const [failedId, setFailedId] = useState<string | undefined>();
    const [openPopup, setOpenPopup] = useState<boolean>(false);
    const [busy, setBusy] = useState<boolean>(false);
    const [actionError, setActionError] = useState<string | null>(null);
    const [reloads, setReloads] = useState<number>(0);

    useEffect(() => {
        if (!id) return;
        let ignore = false;
        getDesk(id)
            .then((loaded) => { if (!ignore) setLoadedDesk(loaded); })
            .catch(() => { if (!ignore) setFailedId(id); });
        return () => { ignore = true; };
    }, [id, reloads]);

    // loadedDesk can still be the previous desk right after the route changes
    const desk = loadedDesk?.id.toLowerCase() === id?.toLowerCase() ? loadedDesk : null;
    if (!desk) {
        return <p className={`text-sm ${failedId?.toLowerCase() === id?.toLowerCase() ? "text-danger" : "text-neutral-600"}`}>{failedId?.toLowerCase() === id?.toLowerCase() ? "Could not load this desk." : "Loading..."}</p>;
    }

    // Runs a maintenance action, then reloads the desk so the page shows the new state
    const act = async (action: () => Promise<void>) => {
        setBusy(true);
        setActionError(null);
        try {
            await action();
            setReloads((n) => n + 1);
        } catch (err) {
            setActionError((err as { status?: number }).status === 404
                ? "Maintenance actions are turned off on this server."
                : "That did not work. Try again.");
        } finally {
            setBusy(false);
        }
    };
    const shown = (desk.lastErrors ?? []).map(({ time_s, errorCode }) => ({ time_s, errorCode }));
    const openErrorCount = openErrors(desk).length;
    const status = deskStatus(desk);
    // time_s is the desk's uptime when the error happened, not a clock time.
    const deskErrors = (desk.lastErrors ?? []).map((error) => new DeskError(formatDuration(error.time_s), error.errorCode, error.fixed ? "Fixed" : "Open"));
    const last = desk.lastErrors?.[0];
    const lastErrorText = last ? `Latest: code ${last.errorCode}, ${formatDuration(last.time_s)} into the desk's uptime.` : "No errors recorded.";
    const poweredOff = desk.poweredOff === true;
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
                    body="The desk stops responding until someone powers it on again."
                    confirmLabel="Power off"
                    onCancel={() => setOpenPopup(false)}
                    onConfirm={() => { setOpenPopup(false); void act(() => setDeskPower(desk.id, false)); }}
                />
            )}
            <PageHeader title={desk.config.name} description={desk.id}>
                <div className="flex flex-wrap items-center gap-2" >
                    {status !== "Ok" && <span className="mr-auto md:mr-2"><DeskStateTag deskState={status} /></span>}
                    <button type="button" className="btn ml-auto whitespace-nowrap md:ml-0" disabled={busy || openErrorCount === 0}
                            onClick={() => void act(() => markErrorsFixed(desk.id, shown))}>
                        {busy ? "Working..." : "Mark as fixed"}
                    </button>
                    <button type="button" className={`btn whitespace-nowrap ${poweredOff ? "" : "text-danger"}`} disabled={busy}
                            onClick={() => poweredOff ? void act(() => setDeskPower(desk.id, true)) : setOpenPopup(true)}>
                        {poweredOff ? "Power on" : "Power off"}
                    </button>
                </div>
            </PageHeader>
            {actionError && <p className="mb-3 text-sm text-danger">{actionError}</p>}
            <div className="w-full flex-col  justify-between" >
                {status !== "Ok" && openErrorCount > 0 && (
                    <div className="mb-3.5 rounded-xl border tint-attention p-4 text-sm" >
                        <p>Likely needs maintenance. {lastErrorText}</p>
                    </div>
                )}
                <div className="grid gap-4 md:grid-cols-2 md:mt-3.5" >
                    <Section title={"Desk info"} className="order-1 md:order-none" >
                        <div className="flex flex-col" >
                            {Array.from(deskProps).map(([key, value]) => (
                                <div key={key} className="flex flex-row justify-between align-middle">
                                    <p className="text-sm text-neutral-600">{key}</p>
                                    <p className="text-sm text-neutral-900 tabular-nums">{value}</p>
                                </div>
                            ))}
                        </div>
                    </Section>
                    <Section title={"Usage, last 14 days"} className="order-2 md:order-none" >
                        <p className="text-sm text-neutral-600">Daily usage is not available yet.</p>
                    </Section>
                </div>
                <Section title="Error history" className="mt-4 md:col-span-2 md:block md:mt-5.5" >
                    {deskErrors.length === 0 && <p className="text-sm text-neutral-600">No errors.</p>}
                    {deskErrors.length > 0 && <p className="text-sm text-neutral-600">{openErrorCount} open, {deskErrors.length - openErrorCount} fixed.</p>}
                    <ListTable<DeskError> listItems={deskErrors} tableHeaders={deskErrors.length != 0 ? Object.keys(deskErrors[0]): []} headerLabels={{Time: "Desk uptime"}} numericColumns={["Code"]}
                    />
                </Section>
            </div>
        </>
    )
}
