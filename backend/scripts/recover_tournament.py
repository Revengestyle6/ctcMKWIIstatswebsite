"""Export or replay a trusted staging recovery file in dependency order."""

import argparse
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from archive_storage import get_archive_storage
from database import get_session_factory
from media_storage import get_media_storage
from tournament_archive import export_event, restore_event


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("export", "restore"))
    parser.add_argument("host", choices=("ctc", "gsc"))
    parser.add_argument("slug")
    parser.add_argument("bundle", type=Path)
    args = parser.parse_args()
    route = (args.host, args.slug)
    storage = get_archive_storage()
    media = get_media_storage()
    with get_session_factory().begin() as session:
        if args.operation == "export":
            body = export_event(session, *route, storage, media)
            with os.fdopen(
                os.open(args.bundle, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600),
                "w",
                encoding="utf-8",
            ) as file:
                file.write(body)
        else:
            bundle = json.loads(args.bundle.read_text(encoding="utf-8"))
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
