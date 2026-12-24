import time


def build_document(product: dict) -> dict:
    doc = {
        "id": product["id"],
        "name": product["name"],
        "indexed_at": product.get("updated_at") or int(time.time()),
    }
    return doc
