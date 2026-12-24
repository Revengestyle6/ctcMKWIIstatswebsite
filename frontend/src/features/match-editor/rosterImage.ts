import { extractImage } from "./image-extraction/imageExtraction";
import type { RosterPlayer } from "./rosterImport";

export const rosterImportPath = "/api/admin/roster-image";
export const rosterImageCopy = {
  imageKind: "roster",
  pickerLabel: "Roster image",
  previewAlt: "Queued roster",
  description:
    "The image is sent to Google Gemini. Use images without personal or confidential information.",
};

export async function scanRosterImage(image: File, signal: AbortSignal): Promise<string> {
  const rows = await extractImage<Pick<RosterPlayer, "friendCode" | "miiName">>(
    rosterImportPath,
    image,
    rosterImageCopy.imageKind,
    signal
  );
  if (!rows.some(({ miiName }) => miiName)) {
    throw new Error("No complete player rows found. Try a clearer image or paste the roster.");
  }
  return [
    "friend code\tMii name",
    ...rows.map(({ friendCode, miiName }) => `${friendCode}\t${miiName}`),
  ].join("\n");
}
