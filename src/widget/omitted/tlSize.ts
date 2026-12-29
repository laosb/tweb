// The page only weighs a pasted message with this (validateRichMessage.ts): its JSON takes no
// fewer bytes than its TL, so nothing the worker would refuse to send passes, and the whole
// TL schema stays in the workers.
export class TLSerialization {
  private size = 0;

  public storeObject(object: unknown, ..._type: unknown[]) {
    this.size += new TextEncoder().encode(JSON.stringify(object)).length;
  }

  public getOffset() {
    return this.size;
  }
}
