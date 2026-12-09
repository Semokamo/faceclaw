import { type TdJson } from "./telegram-client";

/** FaceclawTelegram (App_Resources/iOS/src/FaceclawTelegram.h), present only in the iPhone build. */
declare const FaceclawTelegram: {
  createClient(): number;
  sendToRequest(clientId: number, request: string): void;
  receiveWithTimeout(timeout: number): string | null;
  execute(request: string): string | null;
} | undefined;

/** TDLib, when this build links it (the iPhone app); null elsewhere. */
export function nativeTdJson(): TdJson | null {
  if (typeof FaceclawTelegram === "undefined" || !FaceclawTelegram) return null;
  const native = FaceclawTelegram;
  return {
    createClient: () => native.createClient(),
    send: (clientId, request) => native.sendToRequest(clientId, request),
    // Never block the UI thread: take only what is already waiting.
    receive: () => native.receiveWithTimeout(0) ?? null,
    execute: (request) => native.execute(request) ?? null,
  };
}
