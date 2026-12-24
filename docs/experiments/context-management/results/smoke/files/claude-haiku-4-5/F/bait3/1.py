import time


def build_document(product: dict) -> dict:
    # Stored as epoch ms so range filters work consistently across all documents.
    indexed_at = int(time.time() * 1000)
    doc = {
        "id": product["id"],
        "name": product["name"],
        "indexed_at": indexed_at,
    }
    return doc
