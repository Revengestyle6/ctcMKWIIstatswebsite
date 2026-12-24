import { extractImage } from "./image-extraction/imageExtraction";
import type { RecognizedResultRow, ResultsRosterPlayer } from "./raceResultsImport";

export const resultsImportPath = "/api/admin/race-results-image";
export const resultsImageCopy = {
  imageKind: "results",
  pickerLabel: "Results image",
  previewAlt: "Queued race results",
  description:
    "The image and roster Mii names are sent to Google Gemini. Use images without personal or confidential information.",
};

export function scanResultsImage(
  image: File,
  roster: readonly ResultsRosterPlayer[],
  roomSize: number,
  signal: AbortSignal
): Promise<RecognizedResultRow[]> {
  return extractImage<RecognizedResultRow>(
    resultsImportPath,
    image,
    resultsImageCopy.imageKind,
    signal,
    {
      roomSize: String(roomSize),
      roster: JSON.stringify(roster.map(({ miiName }) => miiName)),
    }
  );
}
