export default class DeskError {
    public Time: string;
    public Code: number;

    constructor(time: string, code: number) {
        this.Time = time;
        this.Code = code;
    }
}
