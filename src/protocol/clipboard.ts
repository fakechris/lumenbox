/** A bounded, text-only clipboard. */
export interface ClipboardReadRequest {
  display?: number;
}

export interface ClipboardWriteRequest {
  display?: number;
  text: string;
  paste?: boolean;
}

export interface ClipboardResult {
  text: string;
  pasted?: true;
}
