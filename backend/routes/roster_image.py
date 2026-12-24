from admin_auth import require_admin
from flask import Blueprint
from roster_image import prepare_roster

from routes.image_extraction import import_availability, import_image

roster_image_api = Blueprint("roster_image", __name__)
PATH = "/api/admin/roster-image"
roster_image_api.add_url_rule(PATH, view_func=import_availability)


@roster_image_api.post(PATH)
@require_admin
def import_roster_image():
    return import_image(
        prepare_roster,
        image_label="roster image",
        fallback="paste the roster",
        import_type="roster",
    )
