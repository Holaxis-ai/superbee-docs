// Resolve error types and the downloader in the same workspace. A different copy of
// the client would make recognized failures look like unknown transport errors.
import { siteHostedExportOwnersV1 } from "@superbee/portal/release/v1";
import { fileURLToPath } from "node:url";

export {
  EXPORT_WINDOW_MS,
  ExportArchiveError,
  HostedCarrierError,
  HostedExportError,
  HostedRouteNotServed,
  isMalformedAnswer,
  RemoteError,
} from "@superbee/cli/hosted-client";

export function publicationExportOwners() {
  return siteHostedExportOwnersV1(fileURLToPath(new URL(".", import.meta.url)));
}
