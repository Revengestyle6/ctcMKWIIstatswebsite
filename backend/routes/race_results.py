from admin_auth import require_admin
from flask import Blueprint
from race_results_image import prepare_results

from routes.image_extraction import import_availability, import_image

race_results_api = Blueprint("race_results", __name__)
PATH = "/api/admin/race-results-image"
race_results_api.add_url_rule(PATH, view_func=import_availability)


@race_results_api.post(PATH)
@require_admin
def import_race_results():
    return import_image(
        prepare_results, image_label="results image", fallback="enter placements manually"
    )
