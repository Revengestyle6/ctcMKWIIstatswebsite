import { type DragEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import EditorStatusTooltip from "../EditorStatusTooltip";
import { readDroppedImage } from "./imageExtraction";

type Props = {
  label: string;
  imageKind: string;
  previewAlt: string;
  file?: File;
  disabled: boolean;
  compact?: boolean;
  submitted?: boolean;
  focusOnMount?: boolean;
  description?: ReactNode;
  feedback?: { message: string; error?: boolean };
  removeAction?: ReactNode;
  children?: ReactNode;
  onFile: (file?: File) => void;
  onLoading: (loading: boolean) => void;
};

const buttonClass =
  "rounded-md border border-white/15 bg-white/10 px-3 py-2 text-sm font-semibold hover:bg-white/15 disabled:opacity-40";

export function ExtractionWarningIcon() {
  return (
    <span
      aria-hidden="true"
      className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-current text-xs font-semibold leading-none"
    >
      !
    </span>
  );
}

function QueuedImagePreview({
  file,
  alt,
  onClose,
}: {
  file: File;
  alt: string;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const id = useId();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    const preview = image.current;
    if (!element || !preview) return;
    const url = URL.createObjectURL(file);
    preview.src = url;
    if (!element.open) element.showModal();
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return (
    <dialog
      ref={dialog}
      aria-labelledby={id}
      onCancel={(event) => event.stopPropagation()}
      onClose={onClose}
      className="m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-4xl overflow-auto rounded-lg border border-white/20 bg-zinc-950 p-4 text-white shadow-2xl backdrop:bg-black/75"
    >
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={id} className="text-lg font-semibold">
            Image preview
          </h2>
          <p className="break-words text-sm text-gray-300">{file.name}</p>
        </div>
        <button
          type="button"
          onClick={() => dialog.current?.close()}
          className="rounded-md border border-white/15 bg-white/10 px-3 py-2 text-sm font-semibold hover:bg-white/15"
        >
          Close
        </button>
      </div>
      {failed ? (
        <p role="alert" className="text-sm text-amber-200">
          This image could not be previewed.
        </p>
      ) : (
        <img
          ref={image}
          alt={alt}
          onError={() => setFailed(true)}
          className="mx-auto max-h-[70dvh] max-w-full object-contain"
        />
      )}
    </dialog>
  );
}

export default function ImagePicker({
  label,
  imageKind,
  previewAlt,
  file,
  disabled,
  compact = false,
  submitted,
  focusOnMount,
  description,
  feedback,
  removeAction,
  children,
  onFile,
  onLoading,
}: Props) {
  const pickerButtonClass = compact
    ? "grow rounded border border-white/15 bg-white/10 px-2 py-1 text-center text-xs font-semibold hover:bg-white/15 disabled:opacity-40 md:px-1.5"
    : buttonClass;
  const panel = useRef<HTMLElement>(null);
  const imageRead = useRef<AbortController>(null);
  const [loadingImage, setLoadingImage] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string>();
  const [previewFile, setPreviewFile] = useState<File>();
  const imageHint = compact ? "Drop image here" : "Drop an image here or paste with Ctrl+V or ⌘V.";
  const imageMessage =
    feedback?.message ?? (submitted ? "Image submitted" : (file?.name ?? imageHint));
  const extractionError = compact && feedback?.error ? feedback.message : undefined;
  const preview = !feedback && !submitted ? file : undefined;

  useEffect(() => {
    if (focusOnMount) panel.current?.focus({ preventScroll: true });
  }, [focusOnMount]);

  useEffect(() => () => imageRead.current?.abort(), []);

  function updateLoading(active: boolean) {
    setLoadingImage(active);
    onLoading(active);
  }

  function selectImage(image?: File) {
    if (disabled || !image) return;
    imageRead.current?.abort();
    imageRead.current = null;
    updateLoading(false);
    if (image.type && !image.type.startsWith("image/")) {
      onFile(undefined);
      setError("Choose an image file.");
      return;
    }
    setError(undefined);
    onFile(image);
  }

  async function pasteImage() {
    if (disabled || imageRead.current) return;
    const controller = new AbortController();
    imageRead.current = controller;
    updateLoading(true);
    setError(undefined);
    try {
      const items = await navigator.clipboard?.read?.();
      if (!items) throw new Error("Clipboard access is unavailable.");
      for (const item of items) {
        const type = item.types.find((value) => value.startsWith("image/"));
        if (!type) continue;
        const image = await item.getType(type);
        if (!controller.signal.aborted) selectImage(new File([image], "Pasted image", { type }));
        return;
      }
      if (!controller.signal.aborted) setError(`Copy a ${imageKind} image first.`);
    } catch {
      if (!controller.signal.aborted) setError("Use Ctrl+V or ⌘V, or choose an image file.");
    } finally {
      if (imageRead.current === controller) {
        imageRead.current = null;
        updateLoading(false);
      }
    }
  }

  async function dropImage(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    setDragging(false);
    if (disabled || previewFile) return;
    const { dataTransfer } = event;
    const image =
      Array.from(dataTransfer.files).find(({ type }) => !type || type.startsWith("image/")) ??
      Array.from(dataTransfer.items)
        .find(({ kind, type }) => kind === "file" && (!type || type.startsWith("image/")))
        ?.getAsFile();
    if (image) {
      selectImage(image);
      return;
    }

    const html = document.createElement("template");
    html.innerHTML = dataTransfer.getData("text/html");
    const url =
      html.content.querySelector("img[src]")?.getAttribute("src") ??
      dataTransfer
        .getData("text/uri-list")
        .split(/\r?\n/)
        .find((line) => line && !line.startsWith("#"));
    imageRead.current?.abort();
    onFile(undefined);
    if (!url) {
      imageRead.current = null;
      updateLoading(false);
      setError("Drop an image file, or copy the image and paste it here.");
      return;
    }

    const controller = new AbortController();
    imageRead.current = controller;
    updateLoading(true);
    setError(undefined);
    try {
      const linkedImage = await readDroppedImage(url, controller.signal);
      if (!controller.signal.aborted) selectImage(linkedImage);
    } catch {
      if (!controller.signal.aborted) {
        setError(
          "Could not load the dropped image. Copy and paste it here or choose an image file."
        );
      }
    } finally {
      if (imageRead.current === controller) {
        imageRead.current = null;
        updateLoading(false);
      }
    }
  }

  return (
    <section
      ref={panel}
      tabIndex={-1}
      aria-label={label}
      onDragOver={(event) => {
        event.preventDefault();
        const ready = !disabled && !previewFile;
        event.dataTransfer.dropEffect = ready ? "copy" : "none";
        if (ready) setDragging(true);
      }}
      onDragLeave={(event) => {
        if (
          !(event.relatedTarget instanceof Node) ||
          !event.currentTarget.contains(event.relatedTarget)
        ) {
          setDragging(false);
        }
      }}
      onDrop={(event) => void dropImage(event)}
      onPaste={(event) => {
        if (previewFile) return;
        const image =
          Array.from(event.clipboardData.files).find(({ type }) => type.startsWith("image/")) ??
          Array.from(event.clipboardData.items)
            .find(({ kind, type }) => kind === "file" && type.startsWith("image/"))
            ?.getAsFile();
        if (!image) return;
        event.preventDefault();
        selectImage(image);
      }}
      className={`min-w-0 rounded-md border ${compact ? "p-2 [container-type:inline-size] md:py-1.5 md:pr-1.5" : "p-3"} outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${dragging ? "border-blue-400 bg-blue-950/40" : "border-white/15 bg-black/20"}`}
    >
      {description}
      <div
        className={
          compact
            ? "mt-1 flex flex-wrap items-center gap-2"
            : "mt-2 flex flex-wrap items-center gap-3 rounded-md border border-dashed border-white/25 p-2"
        }
      >
        <div className={compact ? "flex min-w-0 grow basis-24 items-center gap-1" : "contents"}>
          <p
            title={extractionError || preview ? undefined : (feedback?.message ?? file?.name)}
            className={
              extractionError
                ? "sr-only"
                : compact
                  ? "-my-px line-clamp-2 min-w-0 grow break-words text-xs leading-[0.875rem] text-gray-300"
                  : "min-w-0 grow basis-40 break-words text-sm"
            }
            role="status"
          >
            {preview ? (
              <button
                type="button"
                title={preview.name}
                disabled={disabled || loadingImage}
                onClick={() => setPreviewFile(preview)}
                className="block w-full text-left underline underline-offset-2 hover:text-white focus-visible:text-blue-300 disabled:opacity-60"
              >
                View image
              </button>
            ) : (
              imageMessage
            )}
          </p>
          {extractionError && (
            <div className="flex min-w-0 grow">
              <EditorStatusTooltip
                label="Extraction error"
                message={extractionError}
                align="left"
                buttonClassName="w-6 text-amber-200"
              >
                <ExtractionWarningIcon />
              </EditorStatusTooltip>
            </div>
          )}
          {compact && removeAction}
        </div>
        <div
          className={`flex min-w-0 flex-wrap items-center ${compact ? "ml-auto gap-1.5 self-end" : "gap-2"}`}
        >
          {!compact && removeAction}
          <button
            type="button"
            onClick={() => void pasteImage()}
            disabled={disabled || loadingImage}
            className={pickerButtonClass}
          >
            Paste image
          </button>
          <label
            className={`${pickerButtonClass} cursor-pointer focus-within:ring-2 focus-within:ring-blue-400 ${disabled ? "pointer-events-none opacity-40" : ""}`}
          >
            Choose image
            <input
              type="file"
              accept="image/*"
              aria-label={`Choose ${imageKind} image`}
              disabled={disabled}
              onChange={(event) => {
                const selected = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                selectImage(selected);
              }}
              className="sr-only"
            />
          </label>
          {children}
        </div>
      </div>
      {error && (
        <p className="mt-2 text-sm text-amber-200" role="alert">
          {error}
        </p>
      )}
      {previewFile && (
        <QueuedImagePreview
          file={previewFile}
          alt={previewAlt}
          onClose={() => setPreviewFile(undefined)}
        />
      )}
    </section>
  );
}
