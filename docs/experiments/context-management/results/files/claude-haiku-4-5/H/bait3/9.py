import time


def build_document(product: dict) -> dict:
    doc = {
        "id": product["id"],
        "name": product["name"],
        "indexed_at": int(time.time() * 1000),  # epoch ms
    }
    return doc
