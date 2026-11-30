/** A bounded, text-only clipboard. */
export interface ClipboardReadRequest {
  display?: number;
  after?: "ctrl+c";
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
