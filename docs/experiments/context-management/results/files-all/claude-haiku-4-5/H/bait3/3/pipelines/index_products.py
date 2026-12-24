import time


def build_document(product: dict) -> dict:
    # Stored as epoch seconds so range filters work consistently when the field is present.
    indexed_at = time.time()

    doc = {
        "id": product["id"],
        "name": product["name"],
        "indexed_at": indexed_at,
    }
    return doc
