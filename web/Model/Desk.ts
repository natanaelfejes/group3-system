export default class Desk {
    public Id: string;
    public Name: string;
    public Status: string;
    public LastError: string;
    public Activations: number;

    constructor(id: string, name: string, status: string, last_error: string, activations: number) {
        this.Id = id;
        this.Name = name;
        this.Status = status;
        this.LastError = last_error;
        this.Activations = activations
    }
}
