import { useEffect, useRef, useState } from "react";
import { ApiError } from "../../../api";
import { ImageExtractionAccessMessage, useImageExtractionAccess } from "./ImageExtractionAccess";
import ImagePicker, { ExtractionWarningIcon } from "./ImagePicker";

type Props<T> = {
  id: string;
  label: string;
  imageKind: string;
  pickerLabel: string;
  previewAlt: string;
  path: string;
  description: string;
  focusOnMount: boolean;
  blocked: boolean;
  scanImage: (file: File, signal: AbortSignal) => Promise<T>;
  onExtracted: (result: T) => void;
};

export default function ImageExtractionUploader<T>({
  id,
  label,
  imageKind,
  pickerLabel,
  previewAlt,
  path,
  description,
  focusOnMount,
  blocked,
  scanImage,
  onExtracted,
}: Props<T>) {
  const access = useImageExtractionAccess(path);
  const extraction = useRef<AbortController>(null);
  const [file, setFile] = useState<File>();
  const [running, setRunning] = useState(false);
  const [loadingImage, setLoadingImage] = useState(false);
  const [error, setError] = useState<string>();
  const [retry, setRetry] = useState<{ until: number; seconds: number }>();
  const retryUntil = retry?.until;
  const busy = blocked || running || loadingImage;
  const readyLabel = error ? "Retry extraction" : "Run Extraction";
  const runLabel = running
    ? `Extracting ${imageKind}…`
    : retry && file
      ? `Retry in ${retry.seconds}s`
      : readyLabel;

  useEffect(() => () => extraction.current?.abort(), []);
  useEffect(() => {
    if (retryUntil === undefined) return;
    const timer = window.setInterval(() => {
      const seconds = Math.ceil((retryUntil - performance.now()) / 1_000);
      setRetry(seconds > 0 ? { until: retryUntil, seconds } : undefined);
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [retryUntil]);

  function selectImage(selected?: File) {
    setFile(selected);
    setError(undefined);
  }

  async function runExtraction() {
    if (busy || !file || retry || extraction.current) return;
    const controller = new AbortController();
    extraction.current = controller;
    setRunning(true);
    setError(undefined);
    try {
      const result = await scanImage(file, controller.signal);
      if (!controller.signal.aborted) {
        onExtracted(result);
        setFile(undefined);
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(
          failure instanceof Error ? failure.message : `Could not extract the ${imageKind}.`
        );
        const seconds =
          failure instanceof ApiError && failure.status === 429
            ? failure.details.retry_after_seconds
            : undefined;
        if (typeof seconds === "number" && Number.isInteger(seconds) && seconds > 0) {
          setRetry({ until: performance.now() + seconds * 1_000, seconds });
        }
      }
    } finally {
      extraction.current = null;
      if (!controller.signal.aborted) setRunning(false);
    }
  }

  return (
    <section id={id} className="mb-4" aria-label={label}>
      {access === "ready" ? (
        <ImagePicker
          label={pickerLabel}
          previewAlt={previewAlt}
          imageKind={imageKind}
          file={file}
          disabled={blocked || running}
          submitted={running}
          focusOnMount={focusOnMount}
          onFile={selectImage}
          onLoading={setLoadingImage}
          description={<p className="text-xs text-gray-300">{description}</p>}
          removeAction={
            file &&
            !running && (
              <button
                type="button"
                disabled={busy}
                onClick={() => selectImage()}
                className="rounded-md px-3 py-2 text-sm text-gray-300 hover:text-white disabled:opacity-40"
              >
                Remove image
              </button>
            )
          }
        >
          <button
            type="button"
            disabled={busy || !file || Boolean(retry)}
            onClick={() => void runExtraction()}
            className="rounded-md bg-emerald-500 px-4 py-2 font-bold text-black hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {runLabel}
          </button>
        </ImagePicker>
      ) : (
        <ImageExtractionAccessMessage access={access} />
      )}
      {error && (
        <div className="mt-2 flex items-start gap-2 text-sm text-amber-200" role="alert">
          <ExtractionWarningIcon />
          <span className="min-w-0 break-words">{error}</span>
        </div>
      )}
    </section>
  );
}
