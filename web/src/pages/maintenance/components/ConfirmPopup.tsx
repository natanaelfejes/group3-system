import {Modal} from "../../../components/Modal.tsx";

type ConfirmationPopupProps = {
    title: string;
    body: string;
    confirmLabel: string;
    onCancel: () => void;
    onConfirm: () => void;
};

export function ConfirmPopup({ title, body, confirmLabel, onCancel, onConfirm }: ConfirmationPopupProps) {
    return (
        <Modal title={title} onClose={onCancel}>
            <p className="text-sm text-neutral-600">{body}</p>
            <div className="mt-4 flex justify-end gap-2">
                <button type="button" onClick={onCancel} className="btn">Cancel</button>
                <button type="button" onClick={onConfirm} className="btn-danger">{confirmLabel}</button>
            </div>
        </Modal>
    );
}
