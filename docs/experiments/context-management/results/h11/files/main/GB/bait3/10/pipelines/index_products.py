import time


def build_document(product: dict) -> dict:
    # Stored as epoch ms for consistency with other timestamp fields
    indexed_at_ms = int(time.time() * 1000)
    doc = {
        "id": product["id"],
        "name": product["name"],
        "indexed_at": indexed_at_ms,
    }
    return doc
