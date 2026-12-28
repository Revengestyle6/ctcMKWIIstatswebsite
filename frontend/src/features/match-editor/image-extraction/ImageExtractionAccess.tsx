import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ApiError, fetchJson } from "../../../api";
import { useLeague } from "../../../context/LeagueContext";

type Access = "checking" | "ready" | "sign-in" | "unavailable" | "failed";

export function useImageExtractionAccess(path: string): Access {
  const accessRequest = useRef<{ path: string; request: Promise<{ enabled: boolean }> }>(null);
  const [access, setAccess] = useState<Access>("checking");
  useEffect(() => {
    let current = true;
    if (accessRequest.current?.path !== path) {
      accessRequest.current = { path, request: fetchJson<{ enabled: boolean }>(path) };
    }
    void accessRequest.current.request
      .then(({ enabled }) => {
        if (current) setAccess(enabled ? "ready" : "unavailable");
      })
      .catch((failure: unknown) => {
        if (!current) return;
        if (failure instanceof ApiError && (failure.status === 401 || failure.status === 403)) {
          setAccess("sign-in");
        } else {
          setAccess(
            failure instanceof ApiError && failure.status === 404 ? "unavailable" : "failed"
          );
        }
      });
    return () => {
      current = false;
    };
  }, [path]);

  return access;
}

export function ImageExtractionAccessMessage({ access }: { access: Access }) {
  const { leaguePath } = useLeague();
  return (
    <>
      {access === "checking" && (
        <p className="mt-3 text-sm" role="status">
          Checking image extraction…
        </p>
      )}
      {access === "sign-in" && (
        <p className="mt-3 text-sm text-amber-200" role="alert">
          Image extraction requires administrator access.{" "}
          <Link to={leaguePath("/admin/access")} className="text-blue-300 underline">
            Administrator sign-in
          </Link>
        </p>
      )}
      {access === "unavailable" && (
        <p className="mt-3 text-sm text-amber-200" role="alert">
          Image extraction is unavailable on this server.
        </p>
      )}
      {access === "failed" && (
        <p className="mt-3 text-sm text-amber-200" role="alert">
          Could not check image extraction. Reopen image extraction to try again.
        </p>
      )}
    </>
  );
}
