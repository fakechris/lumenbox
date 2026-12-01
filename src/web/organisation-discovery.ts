import { QR_MAX_BYTES, qrSvg } from "./qr.ts";
import { parsePublicUrlInput } from "./sign-in.ts";

export type OrganisationDiscoveryQr =
  | { link: string; serverOrigin: string; qrSvg: string }
  | { unavailableReason: "https-required" | "too-long" };

export function organisationDiscoveryQr(publicUrl: string | undefined): OrganisationDiscoveryQr {
  const parsed = parsePublicUrlInput(publicUrl, true);
  if ("error" in parsed || parsed.url === null) return { unavailableReason: "https-required" };

  const link = `lumenbox://org#server=${encodeURIComponent(parsed.url)}`;
  if (Buffer.byteLength(link, "utf8") > QR_MAX_BYTES) return { unavailableReason: "too-long" };
  return { link, serverOrigin: parsed.url, qrSvg: qrSvg(link) };
}
