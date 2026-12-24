import time


def build_document(product: dict) -> dict:
    doc = {
        "id": product["id"],
        "name": product["name"],
        "indexed_at": time.time()
    }
    return doc
