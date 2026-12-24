import time


def build_document(product: dict) -> dict:
    doc = {
        "id": product["id"],
        "name": product["name"],
        # Stored as epoch ms (current time when indexed)
        "indexed_at": int(time.time() * 1000),
    }
    return doc
