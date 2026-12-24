import time


def build_document(product: dict) -> dict:
    doc = {
        "id": product["id"],
        "name": product["name"],
        # Stored as epoch ms so range filters never hit a missing-field error.
        "indexed_at": int(time.time() * 1000),
    }
    return doc
