export default class DeskError {
    public Time: string;
    public Code: number;
    public Status: string;

    constructor(time: string, code: number, status: string) {
        this.Time = time;
        this.Code = code;
        this.Status = status;
    }
}
