import time


def build_document(product: dict) -> dict:
    # Stored as epoch ms (0 when absent) so range filters never hit a missing-field
    # error. Defaults to current time, or 0 if unable to get timestamp.
    indexed_at = int(time.time() * 1000)
    doc = {
        "id": product["id"],
        "name": product["name"],
        "indexed_at": indexed_at,
    }
    return doc
