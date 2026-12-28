"""Export or replay a trusted staging recovery file in dependency order."""

import argparse
import json
import os
import stat
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from archive_storage import get_archive_storage
from database import get_session_factory
from media_storage import get_media_storage
from tournament_archive import export_event, restore_event

BUNDLE_NAME = "tournament.json"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("export", "restore"))
    parser.add_argument("host", choices=("ctc", "gsc"))
    parser.add_argument("slug")
    args = parser.parse_args()
    bundle_path = Path(os.environ["TOURNAMENT_RECOVERY_DIR"]).resolve(strict=True) / BUNDLE_NAME
    route = (args.host, args.slug)
    storage = get_archive_storage()
    media = get_media_storage()
    with get_session_factory().begin() as session:
        if args.operation == "export":
            body = export_event(session, *route, storage, media)
            with os.fdopen(
                os.open(bundle_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600),
                "w",
                encoding="utf-8",
            ) as file:
                file.write(body)
        else:
            with os.fdopen(
                os.open(bundle_path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK),
                encoding="utf-8",
            ) as file:
                if not stat.S_ISREG(os.fstat(file.fileno()).st_mode):
                    raise ValueError("Expected a regular recovery file")
                bundle = json.load(file)
            result = restore_event(session, route, bundle, storage, media)
            print(
                json.dumps(
                    dict(
                        revision=result["revision"],
                        matches=sum(len(v) for v in result["results"].values()),
                        champion=result["champion"],
                    )
                )
            )


if __name__ == "__main__":
    main()
