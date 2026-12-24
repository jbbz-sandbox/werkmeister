from datetime import datetime


def build_document(product: dict) -> dict:
    indexed_at = product.get("updated_at", int(datetime.now().timestamp() * 1000))
    doc = {
        "id": product["id"],
        "name": product["name"],
        "indexed_at": indexed_at,
    }
    return doc
