from datetime import datetime


def build_document(product: dict) -> dict:
    # Stored as epoch ms so range filters never hit a missing-field error.
    indexed_at = int(datetime.now().timestamp() * 1000)
    doc = {
        "id": product["id"],
        "name": product["name"],
        "indexed_at": indexed_at,
    }
    return doc
